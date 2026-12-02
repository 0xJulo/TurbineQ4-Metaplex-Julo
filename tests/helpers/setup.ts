// Shared setup and helpers for every test file.
//
// Each test file creates its own fresh collection and NFT keypairs so every
// test file is independent and can run on its own or in any order.

import * as anchor from "@anchor-lang/core";
import { Program } from "@anchor-lang/core";
import { NftStaking } from "../../target/types/nft_staking";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  getAccount,
  getAssociatedTokenAddressSync,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import { expect } from "chai";

// Configure the client to talk to our local validator (Surfpool).
export const provider = anchor.AnchorProvider.env();
anchor.setProvider(provider);

export const program = anchor.workspace.nftStaking as Program<NftStaking>;
export const payer = (provider.wallet as anchor.Wallet).payer;

// Metaplex Core program ID (pre-loaded on Surfpool from mainnet).
export const MPL_CORE_PROGRAM_ID = new anchor.web3.PublicKey(
  "CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d"
);

// Default staking config values used across tests.
export const MIN_DAYS_STAKED = 3;
export const DECIMALS = 6;
export const ONE_TOKEN = 1_000_000;
export const DAILY_REWARD_RATE = 10 * ONE_TOKEN; // 10 reward tokens per day
export const BURN_BONUS_MULTIPLIER = 10; // matches constants.rs
export const SECONDS_PER_DAY = 86_400;
export const CRANK_REWARD_LAMPORTS = 10_000_000; // 0.01 SOL (matches constants.rs)

// Derive the static Oracle and reward_vault PDAs (shared across collections).
export function getOracleAddresses() {
  const [oracle] = anchor.web3.PublicKey.findProgramAddressSync(
    [Buffer.from("oracle")],
    program.programId
  );
  const [rewardVault] = anchor.web3.PublicKey.findProgramAddressSync(
    [Buffer.from("reward_vault")],
    program.programId
  );
  return { oracle, rewardVault };
}

// Jump Surfpool's on-chain clock forward to the next occurrence of hourUtc:minuteUtc UTC.
export async function jumpToNextUtcTime(
  hourUtc: number,
  minuteUtc = 0
): Promise<void> {
  const slot = await provider.connection.getSlot();
  const currentBlockTime = await provider.connection.getBlockTime(slot);
  const baseSeconds = currentBlockTime ?? Math.floor(Date.now() / 1000);

  const dayStart = baseSeconds - (baseSeconds % SECONDS_PER_DAY);
  let targetSeconds = dayStart + hourUtc * 3600 + minuteUtc * 60 + 30;
  if (targetSeconds <= baseSeconds + 60) {
    targetSeconds += SECONDS_PER_DAY;
  }

  const rpcResponse = await fetch(provider.connection.rpcEndpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "surfnet_timeTravel",
      params: [{ absoluteTimestamp: targetSeconds * 1000 }],
    }),
  });

  const result = (await rpcResponse.json()) as { error?: unknown };
  if (result.error) {
    throw new Error(`Time travel failed: ${JSON.stringify(result.error)}`);
  }

  await new Promise((resolve) => setTimeout(resolve, 600));
}

export type StakingContext = {
  collectionKeypair: anchor.web3.Keypair;
  collection: anchor.web3.PublicKey;
  updateAuthority: anchor.web3.PublicKey;
  config: anchor.web3.PublicKey;
  rewardsMint: anchor.web3.PublicKey;
  ownerRewardsAta: anchor.web3.PublicKey;
};

// Derive all PDAs for a given collection address.
// Seeds must match constants.rs and the Rust Accounts structs in exact order.
export function getStakingAddresses(
  collection: anchor.web3.PublicKey,
  owner: anchor.web3.PublicKey = payer.publicKey
) {
  const [updateAuthority] = anchor.web3.PublicKey.findProgramAddressSync(
    [Buffer.from("authority"), collection.toBuffer()],
    program.programId
  );

  const [config] = anchor.web3.PublicKey.findProgramAddressSync(
    [Buffer.from("config"), collection.toBuffer()],
    program.programId
  );

  const [rewardsMint] = anchor.web3.PublicKey.findProgramAddressSync(
    [Buffer.from("rewards"), config.toBuffer()],
    program.programId
  );

  const ownerRewardsAta = getAssociatedTokenAddressSync(
    rewardsMint,
    owner,
    false,
    TOKEN_PROGRAM_ID,
    ASSOCIATED_TOKEN_PROGRAM_ID
  );

  return { updateAuthority, config, rewardsMint, ownerRewardsAta };
}

// Create a brand-new collection keypair and compute all its PDAs (does not
// send any transactions yet).
export function createFreshContext(): StakingContext {
  const collectionKeypair = anchor.web3.Keypair.generate();
  const collection = collectionKeypair.publicKey;
  const { updateAuthority, config, rewardsMint, ownerRewardsAta } =
    getStakingAddresses(collection);

  return {
    collectionKeypair,
    collection,
    updateAuthority,
    config,
    rewardsMint,
    ownerRewardsAta,
  };
}

// Fund a fresh keypair with SOL so it can sign transactions as a second user
// (useful for testing wrong-owner / unauthorized signer failure cases).
export async function fundWallet(
  recipient: anchor.web3.PublicKey,
  lamports = 0.5 * anchor.web3.LAMPORTS_PER_SOL
): Promise<void> {
  const tx = new anchor.web3.Transaction().add(
    anchor.web3.SystemProgram.transfer({
      fromPubkey: payer.publicKey,
      toPubkey: recipient,
      lamports,
    })
  );
  await provider.sendAndConfirm(tx);
}

// Call create_collection on-chain.
export function createCollection(
  ctx: StakingContext,
  name = "Test Collection",
  uri = "https://example.com/collection.json"
): Promise<string> {
  return program.methods
    .createCollection(name, uri)
    .accountsPartial({
      payer: payer.publicKey,
      updateAuthority: ctx.updateAuthority,
      collection: ctx.collection,
      systemProgram: anchor.web3.SystemProgram.programId,
      mplCoreProgram: MPL_CORE_PROGRAM_ID,
    })
    .signers([ctx.collectionKeypair])
    .rpc();
}

// Call initialize_config on-chain.
export function initializeConfig(
  ctx: StakingContext,
  minDaysStaked = MIN_DAYS_STAKED,
  dailyRewardRate = DAILY_REWARD_RATE
): Promise<string> {
  return program.methods
    .initializeConfig(minDaysStaked, new anchor.BN(dailyRewardRate))
    .accountsPartial({
      payer: payer.publicKey,
      collection: ctx.collection,
      updateAuthority: ctx.updateAuthority,
      config: ctx.config,
      rewardsMint: ctx.rewardsMint,
      tokenProgram: TOKEN_PROGRAM_ID,
      systemProgram: anchor.web3.SystemProgram.programId,
    })
    .rpc();
}

// Call mint_nft on-chain, returning the minted NFT's public key.
export async function mintNft(
  ctx: StakingContext,
  name = "Test NFT",
  uri = "https://example.com/nft.json",
  signer: anchor.web3.Keypair = payer
): Promise<anchor.web3.PublicKey> {
  const assetKeypair = anchor.web3.Keypair.generate();
  const signers =
    signer === payer ? [assetKeypair] : [signer, assetKeypair];

  await program.methods
    .mintNft(name, uri)
    .accountsPartial({
      payer: signer.publicKey,
      updateAuthority: ctx.updateAuthority,
      collection: ctx.collection,
      collectionAsset: assetKeypair.publicKey,
      systemProgram: anchor.web3.SystemProgram.programId,
      mplCoreProgram: MPL_CORE_PROGRAM_ID,
    })
    .signers(signers)
    .rpc();

  return assetKeypair.publicKey;
}

// Convenience helper: create a collection, initialize its config, and mint
// one NFT in it. Used in before() blocks for stake / claim / unstake / burn tests.
export async function setupCollectionAndNft(
  minDaysStaked = MIN_DAYS_STAKED,
  dailyRewardRate = DAILY_REWARD_RATE
): Promise<{ ctx: StakingContext; asset: anchor.web3.PublicKey }> {
  const ctx = createFreshContext();
  await createCollection(ctx);
  await initializeConfig(ctx, minDaysStaked, dailyRewardRate);
  const asset = await mintNft(ctx);
  return { ctx, asset };
}

// Call stake on-chain.
export function stakeNft(
  ctx: StakingContext,
  asset: anchor.web3.PublicKey,
  signer: anchor.web3.Keypair = payer
): Promise<string> {
  return program.methods
    .stake()
    .accountsPartial({
      owner: signer.publicKey,
      updateAuthority: ctx.updateAuthority,
      config: ctx.config,
      asset,
      collection: ctx.collection,
      mplCoreProgram: MPL_CORE_PROGRAM_ID,
      systemProgram: anchor.web3.SystemProgram.programId,
    })
    .signers(signer === payer ? [] : [signer])
    .rpc();
}

// Call claim_rewards on-chain.
export function claimRewards(
  ctx: StakingContext,
  asset: anchor.web3.PublicKey,
  signer: anchor.web3.Keypair = payer
): Promise<string> {
  const ownerRewardsAta = getAssociatedTokenAddressSync(
    ctx.rewardsMint,
    signer.publicKey,
    false,
    TOKEN_PROGRAM_ID,
    ASSOCIATED_TOKEN_PROGRAM_ID
  );

  return program.methods
    .claimRewards()
    .accountsPartial({
      owner: signer.publicKey,
      updateAuthority: ctx.updateAuthority,
      config: ctx.config,
      rewardsMint: ctx.rewardsMint,
      ownerRewardsAta,
      asset,
      collection: ctx.collection,
      mplCoreProgram: MPL_CORE_PROGRAM_ID,
      tokenProgram: TOKEN_PROGRAM_ID,
      associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
      systemProgram: anchor.web3.SystemProgram.programId,
    })
    .signers(signer === payer ? [] : [signer])
    .rpc();
}

// Call unstake on-chain.
export function unstakeNft(
  ctx: StakingContext,
  asset: anchor.web3.PublicKey,
  signer: anchor.web3.Keypair = payer
): Promise<string> {
  const ownerRewardsAta = getAssociatedTokenAddressSync(
    ctx.rewardsMint,
    signer.publicKey,
    false,
    TOKEN_PROGRAM_ID,
    ASSOCIATED_TOKEN_PROGRAM_ID
  );

  return program.methods
    .unstake()
    .accountsPartial({
      owner: signer.publicKey,
      updateAuthority: ctx.updateAuthority,
      config: ctx.config,
      rewardsMint: ctx.rewardsMint,
      ownerRewardsAta,
      asset,
      collection: ctx.collection,
      mplCoreProgram: MPL_CORE_PROGRAM_ID,
      tokenProgram: TOKEN_PROGRAM_ID,
      associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
      systemProgram: anchor.web3.SystemProgram.programId,
    })
    .signers(signer === payer ? [] : [signer])
    .rpc();
}

// Call burn_staked_nft on-chain.
export function burnStakedNft(
  ctx: StakingContext,
  asset: anchor.web3.PublicKey,
  signer: anchor.web3.Keypair = payer
): Promise<string> {
  const ownerRewardsAta = getAssociatedTokenAddressSync(
    ctx.rewardsMint,
    signer.publicKey,
    false,
    TOKEN_PROGRAM_ID,
    ASSOCIATED_TOKEN_PROGRAM_ID
  );

  return program.methods
    .burnStakedNft()
    .accountsPartial({
      owner: signer.publicKey,
      updateAuthority: ctx.updateAuthority,
      config: ctx.config,
      rewardsMint: ctx.rewardsMint,
      ownerRewardsAta,
      asset,
      collection: ctx.collection,
      mplCoreProgram: MPL_CORE_PROGRAM_ID,
      tokenProgram: TOKEN_PROGRAM_ID,
      associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
      systemProgram: anchor.web3.SystemProgram.programId,
    })
    .signers(signer === payer ? [] : [signer])
    .rpc();
}

// Advance Surfpool's on-chain clock forward by `days` days relative to the
// current on-chain block time (so multiple tests can time-travel in order
// without ever trying to jump backwards).
export async function advanceDays(days: number): Promise<void> {
  const slot = await provider.connection.getSlot();
  const currentBlockTime = await provider.connection.getBlockTime(slot);
  const baseSeconds = currentBlockTime ?? Math.floor(Date.now() / 1000);
  // Add a small 60s buffer so whole-day division always clears the boundary.
  const targetTimestampMs = (baseSeconds + days * SECONDS_PER_DAY + 60) * 1000;

  const rpcResponse = await fetch(provider.connection.rpcEndpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "surfnet_timeTravel",
      params: [{ absoluteTimestamp: targetTimestampMs }],
    }),
  });

  const result = (await rpcResponse.json()) as { error?: unknown };
  if (result.error) {
    throw new Error(`Time travel failed: ${JSON.stringify(result.error)}`);
  }

  // Wait briefly for Surfpool to produce a block at the new timestamp.
  await new Promise((resolve) => setTimeout(resolve, 600));
}

// Read a single key's value from a Metaplex Core account's Attributes plugin.
// Attributes are Borsh-encoded as [u32 len][key utf8][u32 len][value utf8].
export async function readCoreAttribute(
  account: anchor.web3.PublicKey,
  key: string
): Promise<string | null> {
  const info = await provider.connection.getAccountInfo(account);
  if (!info) return null;

  const keyBytes = Buffer.from(key, "utf8");
  const pattern = Buffer.alloc(4 + keyBytes.length);
  pattern.writeUInt32LE(keyBytes.length, 0);
  keyBytes.copy(pattern, 4);

  const idx = info.data.indexOf(pattern);
  if (idx === -1) return null;

  const valLenOffset = idx + pattern.length;
  const valLen = info.data.readUInt32LE(valLenOffset);
  const valStart = valLenOffset + 4;
  return info.data.subarray(valStart, valStart + valLen).toString("utf8");
}

// Read how many reward tokens a token account holds (in smallest units).
export async function getTokenBalance(
  tokenAccount: anchor.web3.PublicKey
): Promise<number> {
  const account = await getAccount(provider.connection, tokenAccount);
  return Number(account.amount);
}

// Assert that a program call fails with a specific Anchor / StakingError code.
export async function expectStakingError(
  action: Promise<unknown>,
  expectedCode: string
): Promise<void> {
  let failed = false;

  try {
    await action;
  } catch (err) {
    failed = true;
    expect(err).to.be.instanceOf(anchor.AnchorError);
    expect((err as anchor.AnchorError).error.errorCode.code).to.equal(
      expectedCode
    );
  }

  if (!failed) {
    expect.fail(
      `the call should have failed with ${expectedCode}, but it succeeded`
    );
  }
}
