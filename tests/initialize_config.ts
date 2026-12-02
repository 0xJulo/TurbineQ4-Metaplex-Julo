import * as anchor from "@anchor-lang/core";
import { getMint, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { expect } from "chai";
import {
  createCollection,
  createFreshContext,
  DAILY_REWARD_RATE,
  DECIMALS,
  expectStakingError,
  initializeConfig,
  MIN_DAYS_STAKED,
  payer,
  program,
  provider,
  StakingContext,
} from "./helpers/setup";

describe("initialize_config", () => {
  let ctx: StakingContext;

  before(async () => {
    ctx = createFreshContext();
    await createCollection(ctx);
  });

  it("initializes ConfigCollection and rewards_mint with exact settings", async () => {
    await initializeConfig(ctx, MIN_DAYS_STAKED, DAILY_REWARD_RATE);

    // Check every field stored in the ConfigCollection PDA.
    const configAccount = await program.account.configCollection.fetch(
      ctx.config
    );
    expect(configAccount.minDaysStaked).to.equal(MIN_DAYS_STAKED);
    expect(configAccount.dailyRewardRate.toNumber()).to.equal(
      DAILY_REWARD_RATE
    );

    const [, expectedConfigBump] = anchor.web3.PublicKey.findProgramAddressSync(
      [Buffer.from("config"), ctx.collection.toBuffer()],
      program.programId
    );
    const [, expectedRewardsBump] =
      anchor.web3.PublicKey.findProgramAddressSync(
        [Buffer.from("rewards"), ctx.config.toBuffer()],
        program.programId
      );
    expect(configAccount.configBump).to.equal(expectedConfigBump);
    expect(configAccount.rewardsBump).to.equal(expectedRewardsBump);

    // Check the rewards_mint SPL Mint settings.
    const mintInfo = await getMint(provider.connection, ctx.rewardsMint);
    expect(mintInfo.decimals).to.equal(DECIMALS);
    expect(Number(mintInfo.supply)).to.equal(0);
    expect(mintInfo.mintAuthority?.equals(ctx.config)).to.be.true;
  });

  it("fails if collection is not owned by Metaplex Core", async () => {
    const fakeCollection = anchor.web3.Keypair.generate().publicKey;
    const [fakeAuthority] = anchor.web3.PublicKey.findProgramAddressSync(
      [Buffer.from("authority"), fakeCollection.toBuffer()],
      program.programId
    );
    const [fakeConfig] = anchor.web3.PublicKey.findProgramAddressSync(
      [Buffer.from("config"), fakeCollection.toBuffer()],
      program.programId
    );
    const [fakeRewardsMint] = anchor.web3.PublicKey.findProgramAddressSync(
      [Buffer.from("rewards"), fakeConfig.toBuffer()],
      program.programId
    );

    await expectStakingError(
      program.methods
        .initializeConfig(MIN_DAYS_STAKED, new anchor.BN(DAILY_REWARD_RATE))
        .accountsPartial({
          payer: payer.publicKey,
          collection: fakeCollection,
          updateAuthority: fakeAuthority,
          config: fakeConfig,
          rewardsMint: fakeRewardsMint,
          tokenProgram: TOKEN_PROGRAM_ID,
          systemProgram: anchor.web3.SystemProgram.programId,
        })
        .rpc(),
      "ConstraintOwner"
    );
  });
});
