import * as anchor from "@anchor-lang/core";
import { expect } from "chai";
import {
  advanceDays,
  BURN_BONUS_MULTIPLIER,
  burnStakedNft,
  DAILY_REWARD_RATE,
  expectStakingError,
  fundWallet,
  getTokenBalance,
  provider,
  readCoreAttribute,
  setupCollectionAndNft,
  stakeNft,
  StakingContext,
} from "./helpers/setup";

describe("burn_staked_nft", () => {
  let ctx: StakingContext;
  let asset: anchor.web3.PublicKey;

  before(async () => {
    ({ ctx, asset } = await setupCollectionAndNft());
  });

  it("fails if the NFT is not staked", async () => {
    await expectStakingError(burnStakedNft(ctx, asset), "NotStaked");
  });

  it("fails if a non-owner tries to burn the staked NFT", async () => {
    await stakeNft(ctx, asset);
    const stranger = anchor.web3.Keypair.generate();
    await fundWallet(stranger.publicKey);

    await expectStakingError(
      burnStakedNft(ctx, asset, stranger),
      "InvalidOwner"
    );
  });

  it("burns the staked NFT via BurnDelegate, decrements total_staked, and mints burn bonus + unpaid rewards", async () => {
    // Advance 2 days so the user earns 2 days of rewards + 10x burn bonus.
    await advanceDays(2);
    await burnStakedNft(ctx, asset);

    // Exact reward balance: (2 unpaid days + 10x bonus) * DAILY_REWARD_RATE.
    const expectedRewards = (2 + BURN_BONUS_MULTIPLIER) * DAILY_REWARD_RATE;
    expect(await getTokenBalance(ctx.ownerRewardsAta)).to.equal(
      expectedRewards
    );

    // Collection total_staked drops back down to 0.
    expect(await readCoreAttribute(ctx.collection, "total_staked")).to.equal(
      "0"
    );

    // Metaplex Core's BurnV1 either closes the account or leaves a 1-byte
    // tombstone (Key::Uninitialized = 0) so the burned address can't be reused.
    const burnedInfo = await provider.connection.getAccountInfo(asset);
    const isBurned =
      burnedInfo === null ||
      (burnedInfo.data.length === 1 && burnedInfo.data[0] === 0);
    expect(isBurned).to.be.true;
  });
});
