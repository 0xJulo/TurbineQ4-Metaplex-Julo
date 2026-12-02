use anchor_lang::prelude::*;

#[account]
#[derive(InitSpace)]
pub struct ConfigCollection {
    // Admin to set the min days a NFT must be staked
    pub min_days_staked: u16,
    // How much rewards a user will get per day
    pub daily_reward_rate: u64,
    pub config_bump: u8,
    pub rewards_bump: u8,
}

// Mirrors Metaplex Core's ExternalValidationResult enum (exact variant order matters)
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace)]
pub enum ExternalValidationResult {
    Approved,
    Rejected,
    Pass,
}

// Mirrors Metaplex Core's OracleValidation enum (exact variant order matters)
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace)]
pub enum OracleValidation {
    Uninitialized,
    V1 {
        create: ExternalValidationResult,
        transfer: ExternalValidationResult,
        burn: ExternalValidationResult,
        update: ExternalValidationResult,
    },
}

// Oracle PDA read directly by Metaplex Core during NFT transfers.
// With ValidationResultsOffset::Anchor, Core skips the 8-byte Anchor discriminator
// and reads `validation` starting immediately at byte 8.
#[account]
#[derive(InitSpace)]
pub struct Oracle {
    pub validation: OracleValidation,
    pub bump: u8,
    pub vault_bump: u8,
}
