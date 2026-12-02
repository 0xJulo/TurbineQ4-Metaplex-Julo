import * as anchor from "@anchor-lang/core";
import { expect } from "chai";
import {
  advanceDays,
  claimRewards,
  DAILY_REWARD_RATE,
  expectStakingError,
  fundWallet,
  getTokenBalance,
  readCoreAttribute,
  setupCollectionAndNft,
  stakeNft,
  StakingContext,
} from "./helpers/setup";

describe("claim_rewards", () => {
  let ctx: StakingContext;
  let asset: anchor.web3.PublicKey;

  before(async () => {
    ({ ctx, asset } = await setupCollectionAndNft());
  });

  it("fails if the NFT is not staked yet", async () => {
    await expectStakingError(claimRewards(ctx, asset), "NotStaked");
  });

  it("fails if less than 1 full day has passed since staking", async () => {
    await stakeNft(ctx, asset);
    await expectStakingError(claimRewards(ctx, asset), "NoRewardsToClaim");
  });

  it("mints accumulated rewards while keeping the NFT staked and frozen", async () => {
    const originalStakedAt = await readCoreAttribute(asset, "staked_at");

    // Advance 2 full days and claim rewards.
    await advanceDays(2);
    await claimRewards(ctx, asset);

    // Exact reward balance: 2 days * DAILY_REWARD_RATE.
    const balance = await getTokenBalance(ctx.ownerRewardsAta);
    expect(balance).to.equal(2 * DAILY_REWARD_RATE);

    // NFT stays staked with its original staked_at intact and last_claimed_at updated.
    expect(await readCoreAttribute(asset, "staked")).to.equal("true");
    expect(await readCoreAttribute(asset, "staked_at")).to.equal(
      originalStakedAt
    );
    const lastClaimedAt = await readCoreAttribute(asset, "last_claimed_at");
    expect(Number(lastClaimedAt)).to.be.greaterThan(Number(originalStakedAt));

    // Collection total_staked stays at 1.
    expect(await readCoreAttribute(ctx.collection, "total_staked")).to.equal(
      "1"
    );
  });

  it("fails on an immediate second claim (prevents double-claiming)", async () => {
    await expectStakingError(claimRewards(ctx, asset), "NoRewardsToClaim");
  });

  it("fails if a non-owner tries to claim rewards", async () => {
    const stranger = anchor.web3.Keypair.generate();
    await fundWallet(stranger.publicKey);
    await advanceDays(1);

    await expectStakingError(
      claimRewards(ctx, asset, stranger),
      "InvalidOwner"
    );
  });
});
