use anchor_lang::prelude::*;
use anchor_lang::system_program::{transfer, Transfer};

use crate::constants::*;
use crate::state::{ExternalValidationResult, Oracle, OracleValidation};

#[derive(Accounts)]
pub struct CreateOracle<'info> {
    // Pays to initialize the oracle PDA and funds the crank reward vault
    #[account(mut)]
    pub payer: Signer<'info>,
    // Static Oracle PDA read by Metaplex Core during transfers
    #[account(
        init,
        payer = payer,
        space = Oracle::DISCRIMINATOR.len() + Oracle::INIT_SPACE,
        seeds = [ORACLE_SEED],
        bump,
    )]
    pub oracle: Account<'info, Oracle>,
    // Empty SOL vault PDA holding lamports to reward permissionless crankers
    #[account(
        mut,
        seeds = [REWARD_VAULT_SEED],
        bump,
    )]
    pub reward_vault: SystemAccount<'info>,
    pub system_program: Program<'info, System>,
}

impl<'info> CreateOracle<'info> {
    pub fn create_oracle(
        &mut self,
        initial_vault_lamports: u64,
        bumps: &CreateOracleBumps,
    ) -> Result<()> {
        // *******
        // SET INITIAL TRANSFER STATE FROM CURRENT UTC HOUR
        // *******

        let current_time = Clock::get()?.unix_timestamp;
        let seconds_into_day = current_time.rem_euclid(SECONDS_PER_DAY);
        let current_hour_utc = seconds_into_day / SECONDS_PER_HOUR;

        let transfer_state =
            if current_hour_utc >= OPEN_HOUR_UTC && current_hour_utc < CLOSE_HOUR_UTC {
                ExternalValidationResult::Pass
            } else {
                ExternalValidationResult::Rejected
            };

        self.oracle.set_inner(Oracle {
            validation: OracleValidation::V1 {
                create: ExternalValidationResult::Pass,
                transfer: transfer_state,
                burn: ExternalValidationResult::Pass,
                update: ExternalValidationResult::Pass,
            },
            bump: bumps.oracle,
            vault_bump: bumps.reward_vault,
        });

        // *******
        // FUND THE CRANK REWARD VAULT
        // *******

        if initial_vault_lamports > 0 {
            let cpi_ctx = CpiContext::new(
                self.system_program.key(),
                Transfer {
                    from: self.payer.to_account_info(),
                    to: self.reward_vault.to_account_info(),
                },
            );
            transfer(cpi_ctx, initial_vault_lamports)?;
        }

        Ok(())
    }
}
