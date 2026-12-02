use anchor_lang::prelude::*;
use mpl_core::ID as MPL_CORE_ID;
use mpl_core::accounts::BaseCollectionV1;
use mpl_core::instructions::AddCollectionExternalPluginAdapterV1CpiBuilder;
use mpl_core::types::{
    ExternalCheckResult,
    ExternalPluginAdapterInitInfo,
    HookableLifecycleEvent,
    OracleInitInfo,
    PluginAuthority,
    ValidationResultsOffset,
};

use crate::constants::*;
use crate::error::StakingError;
use crate::state::Oracle;

#[derive(Accounts)]
pub struct AddOraclePlugin<'info> {
    // Pays the extra rent for attaching the Oracle plugin to the collection
    #[account(mut)]
    pub payer: Signer<'info>,
    // PDA that controls the collection and signs the Core CPI
    #[account(
        seeds = [AUTHORITY_SEED, collection.key().as_ref()],
        bump,
    )]
    pub update_authority: SystemAccount<'info>,
    /// CHECK: Owned by Metaplex Core; unpacked and verified in add_oracle_plugin
    #[account(
        mut,
        owner = MPL_CORE_ID,
    )]
    pub collection: UncheckedAccount<'info>,
    // Static Oracle PDA registered on the collection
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

impl<'info> AddOraclePlugin<'info> {
    pub fn add_oracle_plugin(&mut self, bumps: &AddOraclePluginBumps) -> Result<()> {
        // *******
        // VERIFY COLLECTION AUTHORITY
        // *******

        let base_collection = BaseCollectionV1::try_from(&self.collection.to_account_info())?;
        require!(
            base_collection.update_authority == self.update_authority.key(),
            StakingError::InvalidAuthority
        );

        let seed_bytes = self.collection.key();
        let signer_seeds: &[&[&[u8]]] = &[&[
            AUTHORITY_SEED,
            seed_bytes.as_ref(),
            &[bumps.update_authority],
        ]];

        // *******
        // ATTACH ORACLE EXTERNAL PLUGIN ADAPTER TO COLLECTION
        // *******

        // flags = 4 (bit 2 = CAN_REJECT): lets the Oracle reject Transfer events
        // outside open hours while skipping Anchor's 8-byte discriminator.
        AddCollectionExternalPluginAdapterV1CpiBuilder::new(
            &self.mpl_core_program.to_account_info(),
        )
        .collection(&self.collection.to_account_info())
        .payer(&self.payer.to_account_info())
        .authority(Some(&self.update_authority.to_account_info()))
        .system_program(&self.system_program.to_account_info())
        .init_info(ExternalPluginAdapterInitInfo::Oracle(OracleInitInfo {
            base_address: self.oracle.key(),
            init_plugin_authority: Some(PluginAuthority::UpdateAuthority),
            lifecycle_checks: vec![(
                HookableLifecycleEvent::Transfer,
                ExternalCheckResult { flags: 4 },
            )],
            base_address_config: None,
            results_offset: Some(ValidationResultsOffset::Anchor),
        }))
        .invoke_signed(signer_seeds)?;

        Ok(())
    }
}
