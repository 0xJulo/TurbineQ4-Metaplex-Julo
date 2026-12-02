import * as anchor from "@anchor-lang/core";
import { expect } from "chai";
import {
  CRANK_REWARD_LAMPORTS,
  createCollection,
  createFreshContext,
  expectStakingError,
  fundWallet,
  getOracleAddresses,
  jumpToNextUtcTime,
  mintNft,
  MPL_CORE_PROGRAM_ID,
  payer,
  program,
  provider,
  StakingContext,
} from "./helpers/setup";

describe("oracle (time-based transfers)", () => {
  let ctx: StakingContext;
  let asset: anchor.web3.PublicKey;
  const { oracle, rewardVault } = getOracleAddresses();
  const INITIAL_VAULT_FUNDING = 5 * CRANK_REWARD_LAMPORTS; // 0.05 SOL

  before(async () => {
    // Jump to midday UTC (12:00) so the oracle initializes in the open (Pass) state.
    await jumpToNextUtcTime(12, 0);

    // Create the static Oracle PDA and fund the crank reward vault.
    await program.methods
      .createOracle(new anchor.BN(INITIAL_VAULT_FUNDING))
      .accountsPartial({
        payer: payer.publicKey,
        oracle,
        rewardVault,
        systemProgram: anchor.web3.SystemProgram.programId,
      })
      .rpc();

    // Create a fresh collection, attach the Oracle plugin to it, and mint an NFT.
    ctx = createFreshContext();
    await createCollection(ctx, "Oracle Gated Collection");
    await program.methods
      .addOraclePlugin()
      .accountsPartial({
        payer: payer.publicKey,
        updateAuthority: ctx.updateAuthority,
        collection: ctx.collection,
        oracle,
        mplCoreProgram: MPL_CORE_PROGRAM_ID,
        systemProgram: anchor.web3.SystemProgram.programId,
      })
      .rpc();

    asset = await mintNft(ctx, "Time-Gated NFT #1");
  });

  it("initializes Oracle in Pass state during open hours and funds reward_vault", async () => {
    const oracleAccount = await program.account.oracle.fetch(oracle);
    expect(oracleAccount.validation).to.have.property("v1");
    expect((oracleAccount.validation as any).v1.transfer).to.have.property(
      "pass"
    );

    const vaultBalance = await provider.connection.getBalance(rewardVault);
    expect(vaultBalance).to.equal(INITIAL_VAULT_FUNDING);
  });

  it("cranks Oracle to Rejected at 17:02 UTC (close boundary) and rewards the caller", async () => {
    const cranker = anchor.web3.Keypair.generate();
    await fundWallet(cranker.publicKey);

    await jumpToNextUtcTime(17, 2);

    const vaultBefore = await provider.connection.getBalance(rewardVault);
    const crankerBefore = await provider.connection.getBalance(
      cranker.publicKey
    );

    await program.methods
      .updateOracle()
      .accountsPartial({
        caller: cranker.publicKey,
        oracle,
        rewardVault,
        systemProgram: anchor.web3.SystemProgram.programId,
      })
      .signers([cranker])
      .rpc();

    // Transfer state flipped to Rejected.
    const oracleAccount = await program.account.oracle.fetch(oracle);
    expect((oracleAccount.validation as any).v1.transfer).to.have.property(
      "rejected"
    );

    // Vault paid out exactly CRANK_REWARD_LAMPORTS to the permissionless cranker.
    const vaultAfter = await provider.connection.getBalance(rewardVault);
    const crankerAfter = await provider.connection.getBalance(
      cranker.publicKey
    );
    expect(vaultBefore - vaultAfter).to.equal(CRANK_REWARD_LAMPORTS);
    expect(crankerAfter).to.be.greaterThan(crankerBefore);
  });

  it("does not pay a second crank reward if state is already Rejected", async () => {
    const vaultBefore = await provider.connection.getBalance(rewardVault);

    await program.methods
      .updateOracle()
      .accountsPartial({
        caller: payer.publicKey,
        oracle,
        rewardVault,
        systemProgram: anchor.web3.SystemProgram.programId,
      })
      .rpc();

    const vaultAfter = await provider.connection.getBalance(rewardVault);
    expect(vaultAfter).to.equal(vaultBefore);
  });

  it("blocks NFT transfer outside open hours (when Oracle is Rejected)", async () => {
    const recipient = anchor.web3.Keypair.generate();
    let failed = false;

    try {
      await program.methods
        .transferNft()
        .accountsPartial({
          owner: payer.publicKey,
          newOwner: recipient.publicKey,
          asset,
          collection: ctx.collection,
          oracle,
          mplCoreProgram: MPL_CORE_PROGRAM_ID,
          systemProgram: anchor.web3.SystemProgram.programId,
        })
        .rpc();
    } catch {
      failed = true;
    }

    expect(failed, "transfer should have been rejected by Oracle").to.be.true;

    // Confirm NFT owner did NOT change.
    const info = await provider.connection.getAccountInfo(asset);
    const currentOwner = new anchor.web3.PublicKey(info!.data.subarray(1, 33));
    expect(currentOwner.equals(payer.publicKey)).to.be.true;
  });

  it("cranks Oracle back to Pass at 09:02 UTC (open boundary) and rewards a permissionless caller", async () => {
    const cranker = anchor.web3.Keypair.generate();
    await fundWallet(cranker.publicKey);

    await jumpToNextUtcTime(9, 2);

    const vaultBefore = await provider.connection.getBalance(rewardVault);

    await program.methods
      .updateOracle()
      .accountsPartial({
        caller: cranker.publicKey,
        oracle,
        rewardVault,
        systemProgram: anchor.web3.SystemProgram.programId,
      })
      .signers([cranker])
      .rpc();

    const oracleAccount = await program.account.oracle.fetch(oracle);
    expect((oracleAccount.validation as any).v1.transfer).to.have.property(
      "pass"
    );

    const vaultAfter = await provider.connection.getBalance(rewardVault);
    expect(vaultBefore - vaultAfter).to.equal(CRANK_REWARD_LAMPORTS);
  });

  it("transfers the NFT during open hours and updates on-chain owner", async () => {
    const recipient = anchor.web3.Keypair.generate();

    await program.methods
      .transferNft()
      .accountsPartial({
        owner: payer.publicKey,
        newOwner: recipient.publicKey,
        asset,
        collection: ctx.collection,
        oracle,
        mplCoreProgram: MPL_CORE_PROGRAM_ID,
        systemProgram: anchor.web3.SystemProgram.programId,
      })
      .rpc();

    // Verify Metaplex Core updated BaseAssetV1.owner to recipient.
    const info = await provider.connection.getAccountInfo(asset);
    const newStoredOwner = new anchor.web3.PublicKey(
      info!.data.subarray(1, 33)
    );
    expect(newStoredOwner.equals(recipient.publicKey)).to.be.true;
  });

  it("fails if a non-owner tries to transfer the NFT", async () => {
    const stranger = anchor.web3.Keypair.generate();
    await fundWallet(stranger.publicKey);

    await expectStakingError(
      program.methods
        .transferNft()
        .accountsPartial({
          owner: stranger.publicKey,
          newOwner: payer.publicKey,
          asset,
          collection: ctx.collection,
          oracle,
          mplCoreProgram: MPL_CORE_PROGRAM_ID,
          systemProgram: anchor.web3.SystemProgram.programId,
        })
        .signers([stranger])
        .rpc(),
      "InvalidOwner"
    );
  });
});
