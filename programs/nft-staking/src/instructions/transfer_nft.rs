use anchor_lang::prelude::*;
use mpl_core::ID as MPL_CORE_ID;
use mpl_core::accounts::BaseAssetV1;
use mpl_core::instructions::TransferV1CpiBuilder;
use mpl_core::types::UpdateAuthority;

use crate::constants::*;
use crate::error::StakingError;
use crate::state::Oracle;

#[derive(Accounts)]
pub struct TransferNft<'info> {
    // Current owner approving and paying for the transfer
    #[account(mut)]
    pub owner: Signer<'info>,
    // Recipient wallet receiving the NFT
    pub new_owner: SystemAccount<'info>,
    /// CHECK: Owned by Metaplex Core; unpacked and verified in transfer_nft
    #[account(
        mut,
        owner = MPL_CORE_ID,
    )]
    pub asset: UncheckedAccount<'info>,
    /// CHECK: Owned by Metaplex Core; holds the Oracle external plugin adapter
    #[account(
        mut,
        owner = MPL_CORE_ID,
    )]
    pub collection: UncheckedAccount<'info>,
    // Static Oracle PDA passed to Core as a remaining account to enforce open hours
    #[account(
        seeds = [ORACLE_SEED],
        bump = oracle.bump,
    )]
    pub oracle: Account<'info, Oracle>,
    /// CHECK: checked by the address constraint to be the Metaplex Core program
    #[account(address = MPL_CORE_ID)]
    pub mpl_core_program: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

impl<'info> TransferNft<'info> {
    pub fn transfer_nft(&mut self) -> Result<()> {
        // *******
        // VERIFY NFT OWNERSHIP AND COLLECTION MEMBERSHIP
        // *******

        let base_asset = BaseAssetV1::try_from(&self.asset.to_account_info())?;
        require!(
            base_asset.owner == self.owner.key(),
            StakingError::InvalidOwner
        );
        require!(
            base_asset.update_authority == UpdateAuthority::Collection(self.collection.key()),
            StakingError::InvalidAuthority
        );

        // *******
        // TRANSFER NFT VIA METAPLEX CORE (ENFORCING ORACLE PLUGIN)
        // *******

        // Pass the Oracle PDA as a read-only remaining account so Metaplex Core
        // rejects the transfer whenever oracle.validation.transfer == Rejected.
        TransferV1CpiBuilder::new(&self.mpl_core_program.to_account_info())
            .asset(&self.asset.to_account_info())
            .collection(Some(&self.collection.to_account_info()))
            .payer(&self.owner.to_account_info())
            .authority(Some(&self.owner.to_account_info()))
            .new_owner(&self.new_owner.to_account_info())
            .system_program(Some(&self.system_program.to_account_info()))
            .add_remaining_account(&self.oracle.to_account_info(), false, false)
            .invoke()?;

        Ok(())
    }
}
