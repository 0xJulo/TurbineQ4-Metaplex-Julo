# Assignment: NFT Staking with Metaplex Core

The goal of this assignment is to:

1. Write an NFT staking program for Metaplex Core assets, where a staked NFT is frozen and earns reward tokens over time.
2. Add a `claim_rewards` instruction that mints the accumulated rewards to the user's Associated Token Account, keeping the NFT staked and frozen.
3. Add a `burn_staked_nft` instruction that uses the BurnDelegate plugin to permanently burn a staked NFT for a large one-time reward bonus.
4. Track a `total_staked` counter as an Attribute on the Collection account, going up on stake and down on unstake.

And optionally:

5. Add an Oracle plugin to the Collection so NFTs can only be transferred during set hours (for example 9AM to 5PM UTC).
6. Write a permissionless instruction that reads the on-chain time and updates the Oracle's Transfer validation state, rewarding the caller for running it close to the open or close time.
7. Write an instruction that transfers the NFT through the program.

The program is written from scratch, using the tutor's reference Core staking program as a guide.

## Code Documentation

- Anchor: https://www.anchor-lang.com/docs
- Metaplex Core: https://www.metaplex.com/docs/smart-contracts/core
- Core plugins: https://www.metaplex.com/docs/smart-contracts/core/plugins
- Oracle plugin: https://www.metaplex.com/docs/smart-contracts/core/external-plugins/oracle
- Program Derived Addresses: https://solana.com/docs/core/pda
- Cross Program Invocation: https://solana.com/docs/core/cpi
- Tokens on Solana: https://solana.com/docs/tokens

## Results

### **Step 1:** Setting up the workspace

- Created the Anchor workspace using Anchor 1.2.2 with TypeScript and Mocha tests
- Removed the default counter template and added `anchor-spl` (1.2.2) and `mpl-core` (0.12.1), with `init-if-needed` turned on in `anchor-lang`
- `mpl-core` is used without its `anchor` feature (which only supports Anchor 0.31/0.32), so Core accounts are taken as `UncheckedAccount` with `owner = MPL_CORE_ID` and unpacked manually with `BaseCollectionV1::try_from` and `BaseAssetV1::try_from`

### **Step 2:** State, constants and errors

- `src/state.rs` defines `ConfigCollection`, one per collection:
  - `min_days_staked`: minimum full days an NFT must stay staked before unstaking
  - `daily_reward_rate`: reward tokens earned per full day staked (in smallest token units)
  - `config_bump` / `rewards_bump`: saved PDA bumps for verification and signing
- `src/constants.rs` defines the PDA seeds (`CONFIG_SEED`, `REWARDS_SEED`, `AUTHORITY_SEED`), `SECONDS_PER_DAY` (`86_400`), and `BURN_BONUS_MULTIPLIER` (`10`)
- `src/error.rs` defines `StakingError` (`InvalidAuthority`, `InvalidOwner`, `AlreadyStaked`, `Overflow`, `NotStaked`, `InvalidTimestamp`, `FreezePeriodNotElapsed`, `NoRewardsToClaim`)

### **Step 3:** Create collection and mint NFT

- `src/instructions/create_collection.rs` CPIs into Metaplex Core (`CreateCollectionV2CpiBuilder`) to create a collection whose `update_authority` is a program PDA (`["authority", collection]`). That PDA holds no data (`SystemAccount`) and lets the program sign Core plugin updates on its own
- `src/instructions/mint_nft.rs` CPIs into Metaplex Core (`CreateV2CpiBuilder`) with `invoke_signed` (signing as `update_authority`) to mint an NFT into the collection, owned by `payer`

### **Step 4:** Initialize config

- `src/instructions/initialize_config.rs` unpacks `collection` as `BaseCollectionV1` and checks `base_collection.update_authority == update_authority.key()` so nobody can initialize config for someone else's collection
- Creates the `config` PDA (`["config", collection]`) sized with `ConfigCollection::DISCRIMINATOR.len() + ConfigCollection::INIT_SPACE`
- Creates `rewards_mint` (`["rewards", config]`) with 6 decimals and `mint::authority = config`, using `InterfaceAccount<Mint>` and `Interface<TokenInterface>` for SPL Token / Token-2022 compatibility

### **Step 5:** Stake

- `src/instructions/stake.rs` verifies `owner` owns the NFT, the NFT belongs to `collection` (`UpdateAuthority::Collection(collection)`), and our `update_authority` PDA controls `collection`
- Attaches or updates the NFT's `Attributes` plugin with `"staked" = "true"` and `"staked_at" = current_time`, rejecting already-staked NFTs with `StakingError::AlreadyStaked` and keeping any unrelated attributes intact
- Freezes the NFT via `FreezeDelegate { frozen: true }`: on first stake `owner` signs to add it and hands control to `PluginAuthority::UpdateAuthority`; on re-stake `update_authority` signs to re-freeze it
- Attaches `BurnDelegate {}` (if not present) with `PluginAuthority::UpdateAuthority` so our program can burn the NFT if the owner later calls `burn_staked_nft`
- Tracks `"total_staked"` in the Collection's `Attributes` plugin, adding `"1"` on first stake or incrementing with `checked_add(1)` on later stakes

### **Step 6:** Claim rewards

- `src/instructions/claim_rewards.rs` pays out accumulated daily rewards while leaving the NFT staked and frozen (and leaving `"total_staked"` unchanged)
- Tracks a separate `"last_claimed_at"` attribute on the NFT (falling back to `"staked_at"` on first claim) so claiming never resets `unstake`'s `min_days_staked` timer and prevents double-claiming
- Requires at least 1 full claimable day (`StakingError::NoRewardsToClaim`), advances `"last_claimed_at"` by exact whole days paid (preserving partial-day progress), and mints `claimable_days * daily_reward_rate` to `owner_rewards_ata` (`init_if_needed`) signed by `config`

### **Step 7:** Unstake

- `src/instructions/unstake.rs` checks `"staked" == "true"` and enforces `total_staked_days >= config.min_days_staked` using `"staked_at"` (`StakingError::FreezePeriodNotElapsed`)
- Resets `"staked"` to `"false"`, `"staked_at"` to `"0"`, and `"last_claimed_at"` to `"0"` on the NFT
- Unfreezes the NFT (`FreezeDelegate { frozen: false }`) signed by `update_authority`, removes `BurnDelegate` (`RemovePluginV1CpiBuilder`) signed by `owner`, and decrements `"total_staked"` on the collection with `checked_sub(1)`
- Mints only the remaining unpaid days since `"last_claimed_at"` (or `"staked_at"` if never claimed) to `owner_rewards_ata`, signed by `config`

### **Step 8:** Burn staked NFT

- `src/instructions/burn_staked_nft.rs` verifies ownership and `"staked" == "true"`, unfreezes the NFT (`FreezeDelegate { frozen: false }`), and permanently burns it via `BurnV1CpiBuilder` signed by `update_authority` using its `BurnDelegate` authority
- Decrements `"total_staked"` on the collection by `1`
- Mints a one-time burn bonus (`BURN_BONUS_MULTIPLIER * daily_reward_rate`, 10x daily rate) plus any unpaid daily rewards to `owner_rewards_ata`, signed by `config`

### **Step 9:** Oracle plugin for time-based transfers (optional task)

- `src/state.rs` adds `Oracle` (with `validation: OracleValidation` placed as the first field so Metaplex Core can read it right after Anchor's 8-byte discriminator using `ValidationResultsOffset::Anchor`), plus `bump` and `vault_bump`
- `src/constants.rs` adds `ORACLE_SEED`, `REWARD_VAULT_SEED`, `OPEN_HOUR_UTC` (`9`), `CLOSE_HOUR_UTC` (`17`), `CRANK_WINDOW_SECONDS` (`600`, 10 minutes), and `CRANK_REWARD_LAMPORTS` (`10_000_000`, 0.01 SOL)
- `src/instructions/create_oracle.rs` initializes the static `oracle` PDA (`["oracle"]`) based on the current UTC hour (`9:00–17:00 UTC` → `Pass`, otherwise `Rejected`) and funds the `reward_vault` SOL PDA (`["reward_vault"]`)
- `src/instructions/add_oracle_plugin.rs` attaches Metaplex Core's Oracle external plugin adapter (`AddCollectionExternalPluginAdapterV1CpiBuilder`) to a collection, checking `HookableLifecycleEvent::Transfer` only with `CAN_REJECT` (`flags = 4`) and `ValidationResultsOffset::Anchor`
- `src/instructions/update_oracle.rs` is permissionless: anyone can call it to update `oracle.validation.transfer` from the on-chain UTC clock, earning `0.01 SOL` from `reward_vault` when their call actually flips the state within 10 minutes of 9AM or 5PM UTC
- `src/instructions/transfer_nft.rs` verifies NFT ownership and collection membership, then CPIs into `TransferV1CpiBuilder` passing `oracle` as a read-only remaining account so Metaplex Core enforces open/closed transfer hours

### **Step 10:** Testing with TypeScript, Mocha and Surfpool

- Tests are TypeScript + Mocha run against Surfpool (which forks Metaplex Core from mainnet and supports `surfnet_timeTravel` for advancing days and exact UTC times on-chain)
- One independent test file per instruction, sharing helpers in `tests/helpers/setup.ts` (`getStakingAddresses`, `getOracleAddresses`, instruction wrappers, `advanceDays`, `jumpToNextUtcTime`, `readCoreAttribute`, `getTokenBalance`, and `expectStakingError`):
  - `tests/create_collection.ts`: happy path checking Core ownership & `update_authority` PDA, plus wrong seeds (`ConstraintSeeds`)
  - `tests/mint_nft.ts`: happy path checking Core ownership & owner pubkey, plus non-Core collection (`ConstraintOwner`)
  - `tests/initialize_config.ts`: happy path checking every `ConfigCollection` field and `rewards_mint` settings, plus non-Core collection (`ConstraintOwner`)
  - `tests/stake.ts`: stakes 1st and 2nd NFTs checking `"staked"`, `"staked_at"`, and `"total_staked"` (`1` → `2`), plus `AlreadyStaked`, `InvalidOwner`, and wrong collection (`InvalidAuthority`)
  - `tests/claim_rewards.ts`: `NotStaked`, `NoRewardsToClaim` before 1 day, happy path after 2 days checking exact token balance (`2 * daily_reward_rate`) while NFT stays staked and `"total_staked"` stays `1`, immediate re-claim blocked (`NoRewardsToClaim`), and `InvalidOwner`
  - `tests/unstake.ts`: `NotStaked`, `FreezePeriodNotElapsed` before `min_days_staked`, `InvalidOwner`, claiming mid-lock then unstaking after lock without double-paying (`4 * daily_reward_rate` total, attributes reset, `"total_staked"` back to `0`), plus re-staking the same NFT
  - `tests/burn_staked_nft.ts`: `NotStaked`, `InvalidOwner`, and happy path after 2 days checking exact reward balance (`12 * daily_reward_rate`), `"total_staked"` back to `0`, and burned Core asset tombstone (`Key::Uninitialized`)
  - `tests/oracle.ts`: initializes `Oracle` and funds `reward_vault`, cranks to `Rejected` at 17:02 UTC paying `0.01 SOL` to a permissionless caller (no second payout when already updated), confirms Core blocks `transfer_nft` outside open hours, cranks back to `Pass` at 09:02 UTC paying a permissionless caller, confirms `transfer_nft` updates the owner during open hours, and rejects non-owner transfers (`InvalidOwner`)

## Running the tests

Start Surfpool in one terminal:

```bash
surfpool start --no-tui --no-deploy --no-studio
```

Then build, deploy, and run all 31 tests in another terminal:

```bash
npm install
anchor test --skip-local-validator
```

All 31 tests passing across 8 test files.
