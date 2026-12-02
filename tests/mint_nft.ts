import * as anchor from "@anchor-lang/core";
import { expect } from "chai";
import {
  createCollection,
  createFreshContext,
  expectStakingError,
  mintNft,
  MPL_CORE_PROGRAM_ID,
  payer,
  program,
  provider,
  StakingContext,
} from "./helpers/setup";

describe("mint_nft", () => {
  let ctx: StakingContext;

  before(async () => {
    ctx = createFreshContext();
    await createCollection(ctx);
  });

  it("mints a Core NFT into the collection owned by the payer", async () => {
    const asset = await mintNft(ctx, "Staker #1", "https://example.com/1");

    // Verify the asset account exists and is owned by Metaplex Core.
    const info = await provider.connection.getAccountInfo(asset);
    expect(info).to.not.be.null;
    expect(info!.owner.equals(MPL_CORE_PROGRAM_ID)).to.be.true;

    // In BaseAssetV1, byte 0 is Key (AssetV1 = 1), bytes 1..33 are owner.
    const storedOwner = new anchor.web3.PublicKey(info!.data.subarray(1, 33));
    expect(storedOwner.equals(payer.publicKey)).to.be.true;
  });

  it("fails if collection is not owned by Metaplex Core", async () => {
    const fakeCollection = anchor.web3.Keypair.generate().publicKey;
    const [fakeAuthority] = anchor.web3.PublicKey.findProgramAddressSync(
      [Buffer.from("authority"), fakeCollection.toBuffer()],
      program.programId
    );
    const assetKeypair = anchor.web3.Keypair.generate();

    await expectStakingError(
      program.methods
        .mintNft("Fake NFT", "https://example.com/fake")
        .accountsPartial({
          payer: payer.publicKey,
          updateAuthority: fakeAuthority,
          collection: fakeCollection,
          collectionAsset: assetKeypair.publicKey,
          systemProgram: anchor.web3.SystemProgram.programId,
          mplCoreProgram: MPL_CORE_PROGRAM_ID,
        })
        .signers([assetKeypair])
        .rpc(),
      "ConstraintOwner"
    );
  });
});
