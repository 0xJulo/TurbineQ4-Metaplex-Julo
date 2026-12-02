use anchor_lang::prelude::*;

#[constant]
pub const CONFIG_SEED: &[u8] = b"config";

#[constant]
pub const REWARDS_SEED: &[u8] = b"rewards";

#[constant]
pub const AUTHORITY_SEED: &[u8] = b"authority";

#[constant]
pub const ORACLE_SEED: &[u8] = b"oracle";

#[constant]
pub const REWARD_VAULT_SEED: &[u8] = b"reward_vault";

pub const SECONDS_PER_DAY: i64 = 86_400;

pub const SECONDS_PER_HOUR: i64 = 3_600;

pub const BURN_BONUS_MULTIPLIER: u64 = 10;

pub const OPEN_HOUR_UTC: i64 = 9; // 9:00 AM UTC
pub const CLOSE_HOUR_UTC: i64 = 17; // 5:00 PM UTC
pub const CRANK_WINDOW_SECONDS: i64 = 600; // 10 minutes after open or close
pub const CRANK_REWARD_LAMPORTS: u64 = 10_000_000; // 0.01 SOL crank reward