use anchor_lang::prelude::*;
use anchor_spl::associated_token::AssociatedToken;
use anchor_spl::token_interface::{
    mint_to_checked,
    Mint,
    MintToChecked,
    TokenAccount,
    TokenInterface,
};
use mpl_core::ID as MPL_CORE_ID;
use mpl_core::accounts::{BaseAssetV1, BaseCollectionV1};
use mpl_core::fetch_plugin;
use mpl_core::instructions::{
    BurnV1CpiBuilder,
    UpdateCollectionPluginV1CpiBuilder,
    UpdatePluginV1CpiBuilder,
};
use mpl_core::types::{
    Attribute,
    Attributes,
    FreezeDelegate,
    Plugin,
    PluginType,
    UpdateAuthority,
};

use crate::constants::*;
use crate::error::StakingError;
use crate::state::ConfigCollection;

#[derive(Accounts)]
pub struct BurnStakedNft<'info> {
    // The NFT owner choosing to burn their staked NFT for a reward bonus
    #[account(mut)]
    pub owner: Signer<'info>,
    // PDA that controls the collection, FreezeDelegate, and BurnDelegate
    #[account(
        seeds = [AUTHORITY_SEED, collection.key().as_ref()],
        bump,
    )]
    pub update_authority: SystemAccount<'info>,
    // Staking rules for this collection, and mint authority for rewards_mint
    #[account(
        seeds = [CONFIG_SEED, collection.key().as_ref()],
        bump = config.config_bump,
    )]
    pub config: Account<'info, ConfigCollection>,
    // Reward token mint (mut because minting increases total supply)
    #[account(
        mut,
        seeds = [REWARDS_SEED, config.key().as_ref()],
        bump = config.rewards_bump,
        mint::token_program = token_program,
    )]
    pub rewards_mint: InterfaceAccount<'info, Mint>,
    // User's token wallet for receiving the burn bonus (created if missing)
    #[account(
        init_if_needed,
        payer = owner,
        associated_token::mint = rewards_mint,
        associated_token::authority = owner,
        associated_token::token_program = token_program,
    )]
    pub owner_rewards_ata: InterfaceAccount<'info, TokenAccount>,
    /// CHECK: Owned by Metaplex Core; unpacked and verified in burn_staked_nft
    #[account(
        mut,
        owner = MPL_CORE_ID,
    )]
    pub asset: UncheckedAccount<'info>,
    /// CHECK: Owned by Metaplex Core; writable for burn and total_staked update
    #[account(
        mut,
        owner = MPL_CORE_ID,
    )]
    pub collection: UncheckedAccount<'info>,
    /// CHECK: checked by the address constraint to be the Metaplex Core program
    #[account(address = MPL_CORE_ID)]
    pub mpl_core_program: UncheckedAccount<'info>,
    pub token_program: Interface<'info, TokenInterface>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

impl<'info> BurnStakedNft<'info> {
    pub fn burn_staked_nft(&mut self, bumps: &BurnStakedNftBumps) -> Result<()> {
        // *******
        // OWNERSHIP AND SET UP
        // *******

        // Verify NFT owner, collection membership, and collection update authority
        let base_asset = BaseAssetV1::try_from(&self.asset.to_account_info())?;
        require!(
            base_asset.owner == self.owner.key(),
            StakingError::InvalidOwner
        );
        require!(
            base_asset.update_authority == UpdateAuthority::Collection(self.collection.key()),
            StakingError::InvalidAuthority
        );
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
        let current_time = Clock::get()?.unix_timestamp;

        // *******
        // VERIFY STAKED AND CALCULATE UNPAID DAYS
        // *******

        let (_, attrs, _) = fetch_plugin::<BaseAssetV1, Attributes>(
            &self.asset.to_account_info(),
            PluginType::Attributes,
        )
        .map_err(|_| StakingError::NotStaked)?;

        let mut is_staked = false;
        let mut staked_at_value: Option<String> = None;
        let mut last_claimed_at_value: Option<String> = None;

        for attribute in attrs.attribute_list {
            match attribute.key.as_str() {
                "staked" => {
                    require!(attribute.value == "true", StakingError::NotStaked);
                    is_staked = true;
                }
                "staked_at" => {
                    staked_at_value = Some(attribute.value);
                }
                "last_claimed_at" => {
                    last_claimed_at_value = Some(attribute.value);
                }
                _ => {}
            }
        }

        require!(is_staked, StakingError::NotStaked);

        let staked_at_timestamp = staked_at_value
            .ok_or(StakingError::InvalidTimestamp)?
            .parse::<i64>()
            .map_err(|_| StakingError::InvalidTimestamp)?;

        let reward_start_timestamp = match last_claimed_at_value {
            Some(val) if val != "0" => val
                .parse::<i64>()
                .map_err(|_| StakingError::InvalidTimestamp)?,
            _ => staked_at_timestamp,
        };

        let unpaid_elapsed = current_time
            .checked_sub(reward_start_timestamp)
            .ok_or(StakingError::InvalidTimestamp)?;
        let unpaid_days = unpaid_elapsed
            .checked_div(SECONDS_PER_DAY)
            .ok_or(StakingError::InvalidTimestamp)?;

        // *******
        // UNFREEZE AND BURN THE NFT VIA BURN DELEGATE
        // *******

        // Unfreeze first — Metaplex Core blocks burning a frozen asset
        UpdatePluginV1CpiBuilder::new(&self.mpl_core_program.to_account_info())
            .asset(&self.asset.to_account_info())
            .collection(Some(&self.collection.to_account_info()))
            .payer(&self.owner.to_account_info())
            .authority(Some(&self.update_authority.to_account_info()))
            .system_program(&self.system_program.to_account_info())
            .plugin(Plugin::FreezeDelegate(FreezeDelegate { frozen: false }))
            .invoke_signed(signer_seeds)?;

        // Permanently burn the NFT using our update_authority PDA's BurnDelegate permission
        BurnV1CpiBuilder::new(&self.mpl_core_program.to_account_info())
            .asset(&self.asset.to_account_info())
            .collection(Some(&self.collection.to_account_info()))
            .payer(&self.owner.to_account_info())
            .authority(Some(&self.update_authority.to_account_info()))
            .system_program(Some(&self.system_program.to_account_info()))
            .invoke_signed(signer_seeds)?;

        // *******
        // DECREMENT TOTAL_STAKED ON COLLECTION
        // *******

        let (_, collection_attrs, _) = fetch_plugin::<BaseCollectionV1, Attributes>(
            &self.collection.to_account_info(),
            PluginType::Attributes,
        )
        .map_err(|_| StakingError::NotStaked)?;

        let mut collection_attribute_list: Vec<Attribute> = Vec::new();
        let mut total_staked: u64 = 0;

        for attribute in collection_attrs.attribute_list {
            if attribute.key == "total_staked" {
                total_staked = attribute
                    .value
                    .parse::<u64>()
                    .map_err(|_| StakingError::Overflow)?;
            } else {
                collection_attribute_list.push(attribute);
            }
        }

        let new_total = total_staked
            .checked_sub(1)
            .ok_or(StakingError::Overflow)?;

        collection_attribute_list.push(Attribute {
            key: "total_staked".to_string(),
            value: new_total.to_string(),
        });

        UpdateCollectionPluginV1CpiBuilder::new(&self.mpl_core_program.to_account_info())
            .collection(&self.collection.to_account_info())
            .payer(&self.owner.to_account_info())
            .authority(Some(&self.update_authority.to_account_info()))
            .system_program(&self.system_program.to_account_info())
            .plugin(Plugin::Attributes(Attributes {
                attribute_list: collection_attribute_list,
            }))
            .invoke_signed(signer_seeds)?;

        // *******
        // MINT BURN BONUS + UNPAID REWARDS
        // *******

        let unpaid_days_u64 =
            u64::try_from(unpaid_days).map_err(|_| StakingError::InvalidTimestamp)?;
        let unpaid_rewards = unpaid_days_u64
            .checked_mul(self.config.daily_reward_rate)
            .ok_or(StakingError::Overflow)?;
        let burn_bonus = self
            .config
            .daily_reward_rate
            .checked_mul(BURN_BONUS_MULTIPLIER)
            .ok_or(StakingError::Overflow)?;
        let total_rewards = unpaid_rewards
            .checked_add(burn_bonus)
            .ok_or(StakingError::Overflow)?;

        if total_rewards > 0 {
            let config_signer_seeds: &[&[&[u8]]] = &[&[
                CONFIG_SEED,
                seed_bytes.as_ref(),
                &[self.config.config_bump],
            ]];

            let cpi_ctx = CpiContext::new_with_signer(
                self.token_program.key(),
                MintToChecked {
                    mint: self.rewards_mint.to_account_info(),
                    to: self.owner_rewards_ata.to_account_info(),
                    authority: self.config.to_account_info(),
                },
                config_signer_seeds,
            );
            mint_to_checked(cpi_ctx, total_rewards, self.rewards_mint.decimals)?;
        }

        Ok(())
    }
}
