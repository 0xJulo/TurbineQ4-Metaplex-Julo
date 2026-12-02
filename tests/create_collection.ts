import * as anchor from "@anchor-lang/core";
import { expect } from "chai";
import {
  createCollection,
  createFreshContext,
  expectStakingError,
  MPL_CORE_PROGRAM_ID,
  payer,
  program,
  provider,
} from "./helpers/setup";

describe("create_collection", () => {
  it("creates a Metaplex Core collection with our update_authority PDA", async () => {
    const ctx = createFreshContext();
    await createCollection(ctx, "Genesis Collection", "https://example.com/col");

    // Verify the collection account exists and is owned by Metaplex Core.
    const info = await provider.connection.getAccountInfo(ctx.collection);
    expect(info).to.not.be.null;
    expect(info!.owner.equals(MPL_CORE_PROGRAM_ID)).to.be.true;

    // In BaseCollectionV1, byte 0 is the Key enum (CollectionV1 = 5), and
    // bytes 1..33 are the 32-byte update_authority pubkey.
    const storedUpdateAuthority = new anchor.web3.PublicKey(
      info!.data.subarray(1, 33)
    );
    expect(storedUpdateAuthority.equals(ctx.updateAuthority)).to.be.true;
  });

  it("fails if update_authority does not match the collection PDA seeds", async () => {
    const ctx = createFreshContext();
    const wrongAuthority = anchor.web3.Keypair.generate().publicKey;

    await expectStakingError(
      program.methods
        .createCollection("Bad Collection", "https://example.com/bad")
        .accountsPartial({
          payer: payer.publicKey,
          updateAuthority: wrongAuthority,
          collection: ctx.collection,
          systemProgram: anchor.web3.SystemProgram.programId,
          mplCoreProgram: MPL_CORE_PROGRAM_ID,
        })
        .signers([ctx.collectionKeypair])
        .rpc(),
      "ConstraintSeeds"
    );
  });
});
