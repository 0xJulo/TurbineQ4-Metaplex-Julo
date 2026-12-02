import * as anchor from "@anchor-lang/core";
import { expect } from "chai";
import {
  createCollection,
  createFreshContext,
  expectStakingError,
  fundWallet,
  mintNft,
  readCoreAttribute,
  setupCollectionAndNft,
  stakeNft,
  StakingContext,
} from "./helpers/setup";

describe("stake", () => {
  let ctx: StakingContext;
  let asset: anchor.web3.PublicKey;

  before(async () => {
    ({ ctx, asset } = await setupCollectionAndNft());
  });

  it("stakes an NFT, sets Attributes, and increments collection total_staked", async () => {
    await stakeNft(ctx, asset);

    // Check NFT staking attributes.
    const staked = await readCoreAttribute(asset, "staked");
    const stakedAt = await readCoreAttribute(asset, "staked_at");
    expect(staked).to.equal("true");
    expect(Number(stakedAt)).to.be.greaterThan(0);

    // Check collection-level total_staked attribute.
    const totalStaked = await readCoreAttribute(ctx.collection, "total_staked");
    expect(totalStaked).to.equal("1");
  });

  it("increments total_staked when a second NFT is staked in the same collection", async () => {
    const secondAsset = await mintNft(ctx, "Staker #2", "https://example.com/2");
    await stakeNft(ctx, secondAsset);

    const totalStaked = await readCoreAttribute(ctx.collection, "total_staked");
    expect(totalStaked).to.equal("2");
  });

  it("fails if the NFT is already staked", async () => {
    await expectStakingError(stakeNft(ctx, asset), "AlreadyStaked");
  });

  it("fails if a non-owner tries to stake the NFT", async () => {
    const stranger = anchor.web3.Keypair.generate();
    await fundWallet(stranger.publicKey);
    const thirdAsset = await mintNft(ctx, "Staker #3", "https://example.com/3");

    await expectStakingError(
      stakeNft(ctx, thirdAsset, stranger),
      "InvalidOwner"
    );
  });

  it("fails if the NFT belongs to a different collection", async () => {
    const otherCtx = createFreshContext();
    await createCollection(otherCtx, "Other Collection");
    const foreignAsset = await mintNft(otherCtx, "Foreign NFT");

    await expectStakingError(
      stakeNft(ctx, foreignAsset),
      "InvalidAuthority"
    );
  });
});
