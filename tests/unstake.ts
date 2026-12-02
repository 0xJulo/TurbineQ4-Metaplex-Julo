import * as anchor from "@anchor-lang/core";
import { expect } from "chai";
import {
  advanceDays,
  claimRewards,
  DAILY_REWARD_RATE,
  expectStakingError,
  fundWallet,
  getTokenBalance,
  MIN_DAYS_STAKED,
  readCoreAttribute,
  setupCollectionAndNft,
  stakeNft,
  StakingContext,
  unstakeNft,
} from "./helpers/setup";

describe("unstake", () => {
  let ctx: StakingContext;
  let asset: anchor.web3.PublicKey;

  before(async () => {
    ({ ctx, asset } = await setupCollectionAndNft(MIN_DAYS_STAKED));
  });

  it("fails if the NFT is not staked", async () => {
    await expectStakingError(unstakeNft(ctx, asset), "NotStaked");
  });

  it("fails if minimum staking period has not elapsed", async () => {
    await stakeNft(ctx, asset);
    await advanceDays(1); // MIN_DAYS_STAKED is 3

    await expectStakingError(
      unstakeNft(ctx, asset),
      "FreezePeriodNotElapsed"
    );
  });

  it("fails if a non-owner tries to unstake", async () => {
    const stranger = anchor.web3.Keypair.generate();
    await fundWallet(stranger.publicKey);

    await expectStakingError(unstakeNft(ctx, asset, stranger), "InvalidOwner");
  });

  it("unstakes after lock period, pays only remaining unpaid days, and decrements total_staked", async () => {
    // Claim 1 day of rewards now (at day 1) to verify claiming does not reset
    // the lock period and unstake does not double-pay that day.
    await claimRewards(ctx, asset);
    expect(await getTokenBalance(ctx.ownerRewardsAta)).to.equal(
      1 * DAILY_REWARD_RATE
    );

    // Advance 3 more days (total 4 days >= MIN_DAYS_STAKED of 3, with 3 unpaid days).
    await advanceDays(3);
    await unstakeNft(ctx, asset);

    // Total balance should be exactly 4 days of rewards (1 claimed + 3 on unstake).
    expect(await getTokenBalance(ctx.ownerRewardsAta)).to.equal(
      4 * DAILY_REWARD_RATE
    );

    // NFT staking attributes are reset.
    expect(await readCoreAttribute(asset, "staked")).to.equal("false");
    expect(await readCoreAttribute(asset, "staked_at")).to.equal("0");
    expect(await readCoreAttribute(asset, "last_claimed_at")).to.equal("0");

    // Collection total_staked is back down to 0.
    expect(await readCoreAttribute(ctx.collection, "total_staked")).to.equal(
      "0"
    );
  });

  it("allows re-staking the same NFT after unstaking", async () => {
    await stakeNft(ctx, asset);

    expect(await readCoreAttribute(asset, "staked")).to.equal("true");
    expect(await readCoreAttribute(ctx.collection, "total_staked")).to.equal(
      "1"
    );
  });
});
