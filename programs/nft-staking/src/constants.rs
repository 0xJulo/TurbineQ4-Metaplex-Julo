use anchor_lang::prelude::*;

#[constant]
pub const CONFIG_SEED: &[u8] = b"config";

#[constant]
pub const REWARDS_SEED: &[u8] = b"rewards";

#[constant]
pub const AUTHORITY_SEED: &[u8] = b"authority";

pub const SECONDS_PER_DAY: i64 = 86_400;

pub const BURN_BONUS_MULTIPLIER: u64 = 10;