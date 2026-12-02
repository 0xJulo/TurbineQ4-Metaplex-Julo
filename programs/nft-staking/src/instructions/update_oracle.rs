use anchor_lang::prelude::*;
use anchor_lang::system_program::{transfer, Transfer};

use crate::constants::*;
use crate::state::{ExternalValidationResult, Oracle, OracleValidation};

#[derive(Accounts)]
pub struct UpdateOracle<'info> {
    // Permissionless caller — anyone can crank the oracle and earn the reward
    #[account(mut)]
    pub caller: Signer<'info>,
    // Static Oracle PDA whose transfer validation state gets updated
    #[account(
        mut,
        seeds = [ORACLE_SEED],
        bump = oracle.bump,
    )]
    pub oracle: Account<'info, Oracle>,
    // SOL vault PDA holding lamports for boundary crank rewards
    #[account(
        mut,
        seeds = [REWARD_VAULT_SEED],
        bump = oracle.vault_bump,
    )]
    pub reward_vault: SystemAccount<'info>,
    pub system_program: Program<'info, System>,
}

impl<'info> UpdateOracle<'info> {
    pub fn update_oracle(&mut self) -> Result<()> {
        // *******
        // COMPUTE EXPECTED TRANSFER STATE FROM CURRENT UTC TIME
        // *******

        let current_time = Clock::get()?.unix_timestamp;
        let seconds_into_day = current_time.rem_euclid(SECONDS_PER_DAY);
        let open_start = OPEN_HOUR_UTC * SECONDS_PER_HOUR;
        let close_start = CLOSE_HOUR_UTC * SECONDS_PER_HOUR;

        let is_open = seconds_into_day >= open_start && seconds_into_day < close_start;
        let new_transfer_state = if is_open {
            ExternalValidationResult::Pass
        } else {
            ExternalValidationResult::Rejected
        };

        // Check whether the transfer state is actually changing
        let previous_transfer_state = match self.oracle.validation {
            OracleValidation::V1 { transfer, .. } => Some(transfer),
            OracleValidation::Uninitialized => None,
        };
        let state_changed = previous_transfer_state != Some(new_transfer_state);

        // *******
        // SAVE UPDATED VALIDATION STATE
        // *******

        self.oracle.validation = OracleValidation::V1 {
            create: ExternalValidationResult::Pass,
            transfer: new_transfer_state,
            burn: ExternalValidationResult::Pass,
            update: ExternalValidationResult::Pass,
        };

        // *******
        // PAY CRANK REWARD IF CALLED NEAR OPEN OR CLOSE BOUNDARY
        // *******

        let near_open =
            seconds_into_day >= open_start && seconds_into_day < open_start + CRANK_WINDOW_SECONDS;
        let near_close = seconds_into_day >= close_start
            && seconds_into_day < close_start + CRANK_WINDOW_SECONDS;

        if state_changed
            && (near_open || near_close)
            && self.reward_vault.lamports() >= CRANK_REWARD_LAMPORTS
        {
            let vault_signer_seeds: &[&[&[u8]]] = &[&[
                REWARD_VAULT_SEED,
                &[self.oracle.vault_bump],
            ]];

            let cpi_ctx = CpiContext::new_with_signer(
                self.system_program.key(),
                Transfer {
                    from: self.reward_vault.to_account_info(),
                    to: self.caller.to_account_info(),
                },
                vault_signer_seeds,
            );
            transfer(cpi_ctx, CRANK_REWARD_LAMPORTS)?;
        }

        Ok(())
    }
}
