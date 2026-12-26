#![no_std]
//! LossBook vault: one capped permission for a tax-loss-harvesting agent.
//!
//! Depositors fund an asset token and the owner sets a policy (agent, max
//! amount per harvest, minimum loss threshold in bps, expiry). Every deposit
//! is credited to its sender in a per-depositor ledger, and each depositor
//! can withdraw their own balance at any time (including while paused).
//! The agent may only record harvests inside those caps; the owner can pause
//! and withdraw only the owner's own credit plus any unallocated funds.
//! v3: `harvest_swap` swaps directly from this vault through the Soroswap
//! router (sell + buyback atomically in one transaction for instant mode),
//! so no agent-account float is involved. The vault authorizes only the
//! exact token transfer to the exact pair for the exact amount.

use soroban_sdk::{
    auth::{ContractContext, InvokerContractAuthEntry, SubContractInvocation},
    contract, contractclient, contracterror, contractimpl, contracttype, symbol_short, token,
    vec, Address, Env, IntoVal, Symbol, Vec,
};

/// Minimal Soroswap router interface (soroswap/core contracts/router).
/// `swap_exact_tokens_for_tokens` calls `to.require_auth()` and pulls
/// `amount_in` of path[0] from `to` into the pair via token.transfer.
#[contractclient(name = "SoroswapRouterClient")]
pub trait SoroswapRouter {
    fn swap_exact_tokens_for_tokens(
        env: Env,
        amount_in: i128,
        amount_out_min: i128,
        path: Vec<Address>,
        to: Address,
        deadline: u64,
    ) -> Vec<i128>;
    fn router_pair_for(env: Env, token_a: Address, token_b: Address) -> Address;
    fn router_get_amounts_out(env: Env, amount_in: i128, path: Vec<Address>) -> Vec<i128>;
}

#[derive(Clone)]
#[contracttype]
pub struct SwapConfig {
    pub router: Address,
    pub quote_token: Address,
}

#[derive(Clone)]
#[contracttype]
pub struct HarvestSwapResult {
    pub receipt_id: u64,
    pub amount_in: i128,
    pub proceeds_usdc: i128,
    pub xlm_returned: i128,
}

#[derive(Clone)]
#[contracttype]
pub struct Policy {
    pub agent: Address,
    pub max_per_harvest: i128,
    pub threshold_bps: u32,
    pub expiry: u64,
}

#[derive(Clone)]
#[contracttype]
pub struct Receipt {
    pub id: u64,
    pub amount: i128,
    pub proceeds_usdc: i128, // scaled by token decimals, as reported by agent
    pub loss_booked: i128,   // scaled USD value, as reported by agent
    pub price_scaled: i128,  // price * 10^7
    pub lot_ref: Symbol,
    pub recorded_at: u64,
}

#[contracttype]
enum DataKey {
    Owner,
    Token,
    Policy,
    Paused,
    HarvestCount,
    TotalLossBooked,
    TotalDeposits,
    Deposit(Address),
    Receipt(u64),
    SwapConfig,
    PendingUsdc(Address),
    Harvesting,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    AlreadyInitialized = 1,
    NotInitialized = 2,
    Paused = 3,
    PolicyExpired = 4,
    ExceedsCap = 5,
    InsufficientBalance = 6,
    InvalidAmount = 7,
    NotAgent = 8,
    SwapNotConfigured = 9,
    SlippageExceeded = 10,
    DeadlinePassed = 11,
}

#[contract]
pub struct LossBookVault;

#[contractimpl]
impl LossBookVault {
    pub fn initialize(
        env: Env,
        owner: Address,
        token: Address,
        agent: Address,
        max_per_harvest: i128,
        threshold_bps: u32,
        expiry: u64,
        router: Address,
        quote_token: Address,
    ) -> Result<(), Error> {
        if env.storage().instance().has(&DataKey::Owner) {
            return Err(Error::AlreadyInitialized);
        }
        if max_per_harvest <= 0 {
            return Err(Error::InvalidAmount);
        }
        owner.require_auth();
        env.storage().instance().set(&DataKey::Owner, &owner);
        env.storage().instance().set(&DataKey::Token, &token);
        env.storage().instance().set(
            &DataKey::Policy,
            &Policy { agent, max_per_harvest, threshold_bps, expiry },
        );
        env.storage().instance().set(&DataKey::Paused, &false);
        env.storage().instance().set(&DataKey::HarvestCount, &0u64);
        env.storage().instance().set(&DataKey::TotalLossBooked, &0i128);
        env.storage().instance().set(&DataKey::TotalDeposits, &0i128);
        env.storage().instance().set(
            &DataKey::SwapConfig,
            &SwapConfig { router, quote_token },
        );
        env.storage().instance().set(&DataKey::Harvesting, &false);
        env.events().publish((symbol_short!("init"),), owner);
        Ok(())
    }

    pub fn deposit(env: Env, from: Address, amount: i128) -> Result<(), Error> {
        Self::require_initialized(&env)?;
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        from.require_auth();
        let token_addr: Address = env.storage().instance().get(&DataKey::Token).unwrap();
        token::Client::new(&env, &token_addr).transfer(
            &from,
            &env.current_contract_address(),
            &amount,
        );
        let credited = Self::depositor_balance(env.clone(), from.clone());
        env.storage()
            .persistent()
            .set(&DataKey::Deposit(from), &(credited + amount));
        let total: i128 = env
            .storage()
            .instance()
            .get(&DataKey::TotalDeposits)
            .unwrap_or(0);
        env.storage()
            .instance()
            .set(&DataKey::TotalDeposits, &(total + amount));
        env.events().publish((symbol_short!("deposit"),), amount);
        Ok(())
    }

    /// Any depositor can withdraw their own credited balance at any time,
    /// including while paused. Nobody can touch another depositor's credit.
    pub fn withdraw_own(env: Env, from: Address, amount: i128) -> Result<(), Error> {
        Self::require_initialized(&env)?;
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        from.require_auth();
        let credited = Self::depositor_balance(env.clone(), from.clone());
        if amount > credited {
            return Err(Error::InsufficientBalance);
        }
        Self::debit_deposit(&env, &from, amount);
        let token_addr: Address = env.storage().instance().get(&DataKey::Token).unwrap();
        token::Client::new(&env, &token_addr).transfer(
            &env.current_contract_address(),
            &from,
            &amount,
        );
        env.events().publish((symbol_short!("withdraw"),), amount);
        Ok(())
    }

    /// Owner withdrawal is limited to the owner's own credited deposits plus
    /// unallocated funds (tokens sent directly to the contract outside
    /// `deposit`). It can never take another depositor's credit.
    pub fn withdraw(env: Env, amount: i128) -> Result<(), Error> {
        let owner = Self::require_initialized(&env)?;
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        owner.require_auth();
        let own = Self::depositor_balance(env.clone(), owner.clone());
        let unallocated = Self::unallocated_balance(env.clone());
        if amount > own + unallocated {
            return Err(Error::InsufficientBalance);
        }
        let debit = if amount < own { amount } else { own };
        if debit > 0 {
            Self::debit_deposit(&env, &owner, debit);
        }
        let token_addr: Address = env.storage().instance().get(&DataKey::Token).unwrap();
        token::Client::new(&env, &token_addr).transfer(
            &env.current_contract_address(),
            &owner,
            &amount,
        );
        env.events().publish((symbol_short!("withdraw"),), amount);
        Ok(())
    }

    pub fn depositor_balance(env: Env, who: Address) -> i128 {
        env.storage()
            .persistent()
            .get(&DataKey::Deposit(who))
            .unwrap_or(0)
    }

    pub fn total_deposits(env: Env) -> i128 {
        env.storage()
            .instance()
            .get(&DataKey::TotalDeposits)
            .unwrap_or(0)
    }

    /// Contract balance not credited to any depositor.
    pub fn unallocated_balance(env: Env) -> i128 {
        let excess = Self::balance(env.clone()) - Self::total_deposits(env);
        if excess > 0 { excess } else { 0 }
    }

    fn debit_deposit(env: &Env, who: &Address, amount: i128) {
        let credited = Self::depositor_balance(env.clone(), who.clone());
        env.storage()
            .persistent()
            .set(&DataKey::Deposit(who.clone()), &(credited - amount));
        let total: i128 = env
            .storage()
            .instance()
            .get(&DataKey::TotalDeposits)
            .unwrap_or(0);
        env.storage()
            .instance()
            .set(&DataKey::TotalDeposits, &(total - amount));
    }

    pub fn set_policy(
        env: Env,
        agent: Address,
        max_per_harvest: i128,
        threshold_bps: u32,
        expiry: u64,
    ) -> Result<(), Error> {
        let owner = Self::require_initialized(&env)?;
        if max_per_harvest <= 0 {
            return Err(Error::InvalidAmount);
        }
        owner.require_auth();
        env.storage().instance().set(
            &DataKey::Policy,
            &Policy { agent, max_per_harvest, threshold_bps, expiry },
        );
        env.events().publish((symbol_short!("policy"),), max_per_harvest);
        Ok(())
    }

    pub fn pause(env: Env) -> Result<(), Error> {
        let owner = Self::require_initialized(&env)?;
        owner.require_auth();
        env.storage().instance().set(&DataKey::Paused, &true);
        env.events().publish((symbol_short!("paused"),), true);
        Ok(())
    }

    pub fn unpause(env: Env) -> Result<(), Error> {
        let owner = Self::require_initialized(&env)?;
        owner.require_auth();
        env.storage().instance().set(&DataKey::Paused, &false);
        env.events().publish((symbol_short!("paused"),), false);
        Ok(())
    }

    /// Agent-only harvest recording hook. Enforces the capped permission
    /// on-chain: pause, expiry, per-harvest cap and vault balance.
    pub fn record_harvest(
        env: Env,
        agent: Address,
        amount: i128,
        proceeds_usdc: i128,
        loss_booked: i128,
        price_scaled: i128,
        lot_ref: Symbol,
    ) -> Result<u64, Error> {
        Self::require_initialized(&env)?;
        let policy: Policy = env.storage().instance().get(&DataKey::Policy).unwrap();
        if agent != policy.agent {
            return Err(Error::NotAgent);
        }
        agent.require_auth();
        if Self::is_paused(env.clone()) {
            return Err(Error::Paused);
        }
        if env.ledger().timestamp() > policy.expiry {
            return Err(Error::PolicyExpired);
        }
        if amount <= 0 || loss_booked < 0 {
            return Err(Error::InvalidAmount);
        }
        if amount > policy.max_per_harvest {
            return Err(Error::ExceedsCap);
        }
        if amount > Self::balance(env.clone()) {
            return Err(Error::InsufficientBalance);
        }
        let id: u64 = env.storage().instance().get(&DataKey::HarvestCount).unwrap();
        let receipt = Receipt {
            id,
            amount,
            proceeds_usdc,
            loss_booked,
            price_scaled,
            lot_ref,
            recorded_at: env.ledger().timestamp(),
        };
        env.storage().persistent().set(&DataKey::Receipt(id), &receipt);
        env.storage().instance().set(&DataKey::HarvestCount, &(id + 1));
        let total: i128 = env.storage().instance().get(&DataKey::TotalLossBooked).unwrap();
        env.storage()
            .instance()
            .set(&DataKey::TotalLossBooked, &(total + loss_booked));
        env.events().publish((symbol_short!("harvest"),), id);
        Ok(id)
    }

    pub fn swap_config(env: Env) -> Option<SwapConfig> {
        env.storage().instance().get(&DataKey::SwapConfig)
    }

    pub fn pending_usdc(env: Env, who: Address) -> i128 {
        env.storage().persistent().get(&DataKey::PendingUsdc(who)).unwrap_or(0)
    }

    /// Owner can update router/quote token (e.g. after a testnet reset).
    pub fn set_swap_config(env: Env, router: Address, quote_token: Address) -> Result<(), Error> {
        let owner = Self::require_initialized(&env)?;
        owner.require_auth();
        env.storage().instance().set(&DataKey::SwapConfig, &SwapConfig { router, quote_token });
        Ok(())
    }

    fn require_agent_policy(env: &Env, agent: &Address) -> Result<Policy, Error> {
        Self::require_initialized(env)?;
        let policy: Policy = env.storage().instance().get(&DataKey::Policy).unwrap();
        if *agent != policy.agent {
            return Err(Error::NotAgent);
        }
        agent.require_auth();
        if Self::is_paused(env.clone()) {
            return Err(Error::Paused);
        }
        if env.ledger().timestamp() > policy.expiry {
            return Err(Error::PolicyExpired);
        }
        Ok(policy)
    }

    /// One router leg from this vault. Authorizes exactly
    /// token_in.transfer(vault, pair, amount_in) and nothing else; the
    /// router's `to.require_auth()` passes because the vault is the direct
    /// caller and `to` is the vault itself.
    fn router_leg(
        env: &Env,
        cfg: &SwapConfig,
        token_in: &Address,
        token_out: &Address,
        amount_in: i128,
        amount_out_min: i128,
        deadline: u64,
    ) -> i128 {
        let me = env.current_contract_address();
        let router = SoroswapRouterClient::new(env, &cfg.router);
        let pair = router.router_pair_for(token_in, token_out);
        env.authorize_as_current_contract(vec![
            env,
            InvokerContractAuthEntry::Contract(SubContractInvocation {
                context: ContractContext {
                    contract: token_in.clone(),
                    fn_name: Symbol::new(env, "transfer"),
                    args: (me.clone(), pair, amount_in).into_val(env),
                },
                sub_invocations: vec![env],
            }),
        ]);
        let path = vec![env, token_in.clone(), token_out.clone()];
        let amounts = router.swap_exact_tokens_for_tokens(
            &amount_in,
            &amount_out_min,
            &path,
            &me,
            &deadline,
        );
        amounts.get(amounts.len() - 1).unwrap_or(0)
    }

    fn write_receipt(
        env: &Env,
        amount: i128,
        proceeds_usdc: i128,
        loss_booked: i128,
        price_scaled: i128,
        lot_ref: Symbol,
    ) -> u64 {
        let id: u64 = env.storage().instance().get(&DataKey::HarvestCount).unwrap();
        let receipt = Receipt {
            id,
            amount,
            proceeds_usdc,
            loss_booked,
            price_scaled,
            lot_ref,
            recorded_at: env.ledger().timestamp(),
        };
        env.storage().persistent().set(&DataKey::Receipt(id), &receipt);
        env.storage().instance().set(&DataKey::HarvestCount, &(id + 1));
        let total: i128 = env.storage().instance().get(&DataKey::TotalLossBooked).unwrap();
        env.storage().instance().set(&DataKey::TotalLossBooked, &(total + loss_booked));
        env.events().publish((symbol_short!("harvest"),), id);
        id
    }

    /// Swap directly from this vault. Instant mode (sell_only=false) sells
    /// `amount` of the vault token to the quote token and buys straight back
    /// with all proceeds, atomically in this one transaction: if either leg
    /// misses its slippage floor the whole harvest reverts and the
    /// depositor's credit is untouched. The depositor's credit is reduced
    /// only by the actual round-trip spread (amount - xlm_returned).
    /// Sell-only mode (31-day countries) parks proceeds as pending USDC
    /// credited to the depositor until `harvest_buyback`.
    #[allow(clippy::too_many_arguments)]
    pub fn harvest_swap(
        env: Env,
        agent: Address,
        depositor: Address,
        amount: i128,
        min_usdc_out: i128,
        min_xlm_back: i128,
        deadline: u64,
        sell_only: bool,
        loss_booked: i128,
        price_scaled: i128,
        lot_ref: Symbol,
    ) -> Result<HarvestSwapResult, Error> {
        let policy = Self::require_agent_policy(&env, &agent)?;
        let now = env.ledger().timestamp();
        if deadline < now || deadline > now + 600 {
            return Err(Error::DeadlinePassed);
        }
        if amount <= 0 || min_usdc_out <= 0 || loss_booked < 0 || (!sell_only && min_xlm_back <= 0) {
            return Err(Error::InvalidAmount);
        }
        if amount > policy.max_per_harvest {
            return Err(Error::ExceedsCap);
        }
        let credited = Self::depositor_balance(env.clone(), depositor.clone());
        if amount > credited || amount > Self::balance(env.clone()) {
            return Err(Error::InsufficientBalance);
        }
        let cfg: SwapConfig = env
            .storage()
            .instance()
            .get(&DataKey::SwapConfig)
            .ok_or(Error::SwapNotConfigured)?;
        if env.storage().instance().get::<_, bool>(&DataKey::Harvesting).unwrap_or(false) {
            return Err(Error::Paused);
        }
        env.storage().instance().set(&DataKey::Harvesting, &true);
        let token_addr: Address = env.storage().instance().get(&DataKey::Token).unwrap();
        let me = env.current_contract_address();
        let xlm_before = Self::balance(env.clone());
        let usdc_before = token::Client::new(&env, &cfg.quote_token).balance(&me);

        let proceeds = Self::router_leg(&env, &cfg, &token_addr, &cfg.quote_token, amount, min_usdc_out, deadline);
        let usdc_after_sell = token::Client::new(&env, &cfg.quote_token).balance(&me);
        let actual_proceeds = usdc_after_sell - usdc_before;
        if actual_proceeds < min_usdc_out || proceeds < min_usdc_out {
            return Err(Error::SlippageExceeded);
        }

        let mut xlm_returned: i128 = 0;
        if sell_only {
            Self::debit_deposit(&env, &depositor, amount);
            let pending = Self::pending_usdc(env.clone(), depositor.clone());
            env.storage()
                .persistent()
                .set(&DataKey::PendingUsdc(depositor.clone()), &(pending + actual_proceeds));
        } else {
            Self::router_leg(&env, &cfg, &cfg.quote_token, &token_addr, actual_proceeds, min_xlm_back, deadline);
            let xlm_after = Self::balance(env.clone());
            // Actual returned = amount minus the vault's net XLM decrease.
            xlm_returned = amount - (xlm_before - xlm_after);
            if xlm_returned < min_xlm_back || xlm_returned < 0 {
                return Err(Error::SlippageExceeded);
            }
            let spread = amount - xlm_returned;
            if spread > 0 {
                Self::debit_deposit(&env, &depositor, spread);
            } else if spread < 0 {
                // Rare positive round-trip: credit the gain to the depositor.
                let c = Self::depositor_balance(env.clone(), depositor.clone());
                env.storage().persistent().set(&DataKey::Deposit(depositor.clone()), &(c - spread));
                let total: i128 = env.storage().instance().get(&DataKey::TotalDeposits).unwrap_or(0);
                env.storage().instance().set(&DataKey::TotalDeposits, &(total - spread));
            }
        }
        env.storage().instance().set(&DataKey::Harvesting, &false);
        let receipt_id = Self::write_receipt(&env, amount, actual_proceeds, loss_booked, price_scaled, lot_ref);
        Ok(HarvestSwapResult { receipt_id, amount_in: amount, proceeds_usdc: actual_proceeds, xlm_returned })
    }

    /// Delayed buyback: spend a depositor's pending USDC back into the vault
    /// token and credit the actual XLM returned to that depositor.
    pub fn harvest_buyback(
        env: Env,
        agent: Address,
        depositor: Address,
        usdc_amount: i128,
        min_xlm_out: i128,
        deadline: u64,
        lot_ref: Symbol,
    ) -> Result<i128, Error> {
        Self::require_agent_policy(&env, &agent)?;
        let now = env.ledger().timestamp();
        if deadline < now || deadline > now + 600 {
            return Err(Error::DeadlinePassed);
        }
        if usdc_amount <= 0 || min_xlm_out <= 0 {
            return Err(Error::InvalidAmount);
        }
        let pending = Self::pending_usdc(env.clone(), depositor.clone());
        if usdc_amount > pending {
            return Err(Error::InsufficientBalance);
        }
        let cfg: SwapConfig = env
            .storage()
            .instance()
            .get(&DataKey::SwapConfig)
            .ok_or(Error::SwapNotConfigured)?;
        let token_addr: Address = env.storage().instance().get(&DataKey::Token).unwrap();
        let xlm_before = Self::balance(env.clone());
        Self::router_leg(&env, &cfg, &cfg.quote_token, &token_addr, usdc_amount, min_xlm_out, deadline);
        let returned = Self::balance(env.clone()) - xlm_before;
        if returned < min_xlm_out {
            return Err(Error::SlippageExceeded);
        }
        env.storage()
            .persistent()
            .set(&DataKey::PendingUsdc(depositor.clone()), &(pending - usdc_amount));
        let credited = Self::depositor_balance(env.clone(), depositor.clone());
        env.storage()
            .persistent()
            .set(&DataKey::Deposit(depositor.clone()), &(credited + returned));
        let total: i128 = env.storage().instance().get(&DataKey::TotalDeposits).unwrap_or(0);
        env.storage().instance().set(&DataKey::TotalDeposits, &(total + returned));
        Self::write_receipt(&env, returned, usdc_amount, 0, 0, lot_ref);
        Ok(returned)
    }

    pub fn balance(env: Env) -> i128 {
        let token_addr: Address = match env.storage().instance().get(&DataKey::Token) {
            Some(t) => t,
            None => return 0,
        };
        token::Client::new(&env, &token_addr).balance(&env.current_contract_address())
    }

    pub fn policy(env: Env) -> Option<Policy> {
        env.storage().instance().get(&DataKey::Policy)
    }

    pub fn is_paused(env: Env) -> bool {
        env.storage().instance().get(&DataKey::Paused).unwrap_or(false)
    }

    pub fn harvest_count(env: Env) -> u64 {
        env.storage().instance().get(&DataKey::HarvestCount).unwrap_or(0)
    }

    pub fn total_loss_booked(env: Env) -> i128 {
        env.storage()
            .instance()
            .get(&DataKey::TotalLossBooked)
            .unwrap_or(0)
    }

    pub fn receipt(env: Env, id: u64) -> Option<Receipt> {
        env.storage().persistent().get(&DataKey::Receipt(id))
    }

    fn require_initialized(env: &Env) -> Result<Address, Error> {
        env.storage()
            .instance()
            .get(&DataKey::Owner)
            .ok_or(Error::NotInitialized)
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::testutils::{Address as _, Ledger};
    use soroban_sdk::{token::StellarAssetClient, Env};


    // Mock Soroswap router: pair is itself; rate XLM->USDC = /4,
    // USDC->XLM = *4 minus 1% spread, paid from its own token balances.
    #[contract]
    pub struct MockRouter;
    #[contracttype]
    enum MockKey { Xlm, Usdc }
    #[contractimpl]
    impl MockRouter {
        pub fn init(env: Env, xlm: Address, usdc: Address) {
            env.storage().instance().set(&MockKey::Xlm, &xlm);
            env.storage().instance().set(&MockKey::Usdc, &usdc);
        }
        pub fn router_pair_for(env: Env, _a: Address, _b: Address) -> Address {
            env.current_contract_address()
        }
        pub fn router_get_amounts_out(env: Env, amount_in: i128, path: Vec<Address>) -> Vec<i128> {
            let xlm: Address = env.storage().instance().get(&MockKey::Xlm).unwrap();
            let out = if path.get(0).unwrap() == xlm { amount_in / 4 } else { amount_in * 4 * 99 / 100 };
            vec![&env, amount_in, out]
        }
        pub fn swap_exact_tokens_for_tokens(
            env: Env, amount_in: i128, amount_out_min: i128, path: Vec<Address>, to: Address, _deadline: u64,
        ) -> Vec<i128> {
            to.require_auth();
            let token_in = path.get(0).unwrap();
            let token_out = path.get(1).unwrap();
            let xlm: Address = env.storage().instance().get(&MockKey::Xlm).unwrap();
            let out = if token_in == xlm { amount_in / 4 } else { amount_in * 4 * 99 / 100 };
            assert!(out >= amount_out_min, "slippage");
            token::Client::new(&env, &token_in).transfer(&to, &env.current_contract_address(), &amount_in);
            token::Client::new(&env, &token_out).transfer(&env.current_contract_address(), &to, &out);
            vec![&env, amount_in, out]
        }
    }

    fn setup_v3() -> (Env, LossBookVaultClient<'static>, Address, Address, Address, Address) {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().set_timestamp(1_700_000_000);
        let owner = Address::generate(&env);
        let agent = Address::generate(&env);
        let xlm_sac = env.register_stellar_asset_contract_v2(owner.clone());
        let usdc_sac = env.register_stellar_asset_contract_v2(owner.clone());
        let (xlm, usdc) = (xlm_sac.address(), usdc_sac.address());
        StellarAssetClient::new(&env, &xlm).mint(&owner, &100_000);
        let router_id = env.register(MockRouter, ());
        let router = MockRouterClient::new(&env, &router_id);
        router.init(&xlm, &usdc);
        StellarAssetClient::new(&env, &xlm).mint(&router_id, &1_000_000);
        StellarAssetClient::new(&env, &usdc).mint(&router_id, &1_000_000);
        let contract_id = env.register(LossBookVault, ());
        let client = LossBookVaultClient::new(&env, &contract_id);
        client.initialize(&owner, &xlm, &agent, &1_000, &1_000, &1_800_000_000, &router_id, &usdc);
        client.deposit(&owner, &5_000);
        (env, client, owner, agent, xlm, usdc)
    }

    #[test]
    fn harvest_swap_directly_from_vault_instant() {
        let (_env, client, owner, agent, _x, _u) = setup_v3();
        // 1000 XLM -> 250 USDC -> 990 XLM back; credit drops only by spread.
        let r = client.harvest_swap(&agent, &owner, &1_000, &240, &980, &1_700_000_300, &false, &160, &2_600_000, &symbol_short!("lot001"));
        assert_eq!(r.proceeds_usdc, 250);
        assert_eq!(r.xlm_returned, 990);
        assert_eq!(client.balance(), 4_990);
        assert_eq!(client.depositor_balance(&owner), 4_990);
        assert_eq!(client.total_deposits(), 4_990);
        assert_eq!(client.harvest_count(), 1);
        assert_eq!(client.receipt(&0).unwrap().proceeds_usdc, 250);
        // Withdraw the rest: depositor still controls their money.
        client.withdraw_own(&owner, &4_990);
        assert_eq!(client.balance(), 0);
    }

    #[test]
    fn harvest_swap_sell_only_then_buyback() {
        let (_env, client, owner, agent, _x, _u) = setup_v3();
        let r = client.harvest_swap(&agent, &owner, &1_000, &240, &0, &1_700_000_300, &true, &160, &2_600_000, &symbol_short!("lot001"));
        assert_eq!(r.proceeds_usdc, 250);
        assert_eq!(client.depositor_balance(&owner), 4_000);
        assert_eq!(client.pending_usdc(&owner), 250);
        let back = client.harvest_buyback(&agent, &owner, &250, &980, &1_700_000_300, &symbol_short!("buyback"));
        assert_eq!(back, 990);
        assert_eq!(client.pending_usdc(&owner), 0);
        assert_eq!(client.depositor_balance(&owner), 4_990);
    }

    #[test]
    fn harvest_swap_guards() {
        let (env, client, owner, agent, _x, _u) = setup_v3();
        let stranger = Address::generate(&env);
        // over cap
        assert!(client.try_harvest_swap(&agent, &owner, &1_001, &1, &1, &1_700_000_300, &false, &1, &1, &symbol_short!("x")).is_err());
        // not agent
        assert!(client.try_harvest_swap(&stranger, &owner, &100, &1, &1, &1_700_000_300, &false, &1, &1, &symbol_short!("x")).is_err());
        // depositor with no credit
        assert!(client.try_harvest_swap(&agent, &stranger, &100, &1, &1, &1_700_000_300, &false, &1, &1, &symbol_short!("x")).is_err());
        // slippage floor too high -> revert, credit untouched
        assert!(client.try_harvest_swap(&agent, &owner, &1_000, &240, &999, &1_700_000_300, &false, &1, &1, &symbol_short!("x")).is_err());
        assert_eq!(client.depositor_balance(&owner), 5_000);
        assert_eq!(client.balance(), 5_000);
        // deadline in past
        assert!(client.try_harvest_swap(&agent, &owner, &100, &1, &1, &1_600_000_000, &false, &1, &1, &symbol_short!("x")).is_err());
        // paused
        client.pause();
        assert!(client.try_harvest_swap(&agent, &owner, &100, &1, &1, &1_700_000_300, &false, &1, &1, &symbol_short!("x")).is_err());
    }

    fn setup() -> (Env, LossBookVaultClient<'static>, Address, Address, Address) {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().set_timestamp(1_700_000_000);
        let owner = Address::generate(&env);
        let agent = Address::generate(&env);
        let sac = env.register_stellar_asset_contract_v2(owner.clone());
        let token_addr = sac.address();
        StellarAssetClient::new(&env, &token_addr).mint(&owner, &10_000);
        let contract_id = env.register(LossBookVault, ());
        let client = LossBookVaultClient::new(&env, &contract_id);
        let dummy_router = Address::generate(&env);
        let dummy_usdc = Address::generate(&env);
        client.initialize(&owner, &token_addr, &agent, &1_000, &1_000, &1_800_000_000, &dummy_router, &dummy_usdc);
        client.deposit(&owner, &5_000);
        (env, client, owner, agent, token_addr)
    }

    #[test]
    fn deposit_and_balance() {
        let (_env, client, _owner, _agent, _t) = setup();
        assert_eq!(client.balance(), 5_000);
        assert_eq!(client.harvest_count(), 0);
    }

    #[test]
    fn agent_records_harvest_within_cap() {
        let (_env, client, _owner, agent, _t) = setup();
        let id = client.record_harvest(
            &agent,
            &1_000,
            &300,
            &120,
            &3_000_000,
            &symbol_short!("lot001"),
        );
        assert_eq!(id, 0);
        assert_eq!(client.harvest_count(), 1);
        assert_eq!(client.total_loss_booked(), 120);
        assert_eq!(client.receipt(&0).unwrap().amount, 1_000);
    }

    #[test]
    fn cap_pause_expiry_and_agent_are_enforced() {
        let (env, client, _owner, agent, _t) = setup();
        let stranger = Address::generate(&env);
        assert!(client
            .try_record_harvest(&stranger, &10, &3, &1, &1, &symbol_short!("x"))
            .is_err());
        assert!(client
            .try_record_harvest(&agent, &1_001, &3, &1, &1, &symbol_short!("x"))
            .is_err());
        client.pause();
        assert!(client
            .try_record_harvest(&agent, &10, &3, &1, &1, &symbol_short!("x"))
            .is_err());
        // Owner can still withdraw while paused.
        client.withdraw(&500);
        assert_eq!(client.balance(), 4_500);
        client.unpause();
        env.ledger().set_timestamp(1_900_000_000); // past expiry
        assert!(client
            .try_record_harvest(&agent, &10, &3, &1, &1, &symbol_short!("x"))
            .is_err());
    }
    #[test]
    fn every_depositor_withdraws_only_their_own() {
        let (env, client, owner, _agent, token_addr) = setup();
        let alice = Address::generate(&env);
        let bob = Address::generate(&env);
        let sac = StellarAssetClient::new(&env, &token_addr);
        sac.mint(&alice, &2_000);
        sac.mint(&bob, &3_000);
        client.deposit(&alice, &700);
        client.deposit(&bob, &900);
        assert_eq!(client.depositor_balance(&owner), 5_000);
        assert_eq!(client.depositor_balance(&alice), 700);
        assert_eq!(client.total_deposits(), 6_600);
        // Cannot exceed own credit, even though vault holds more.
        assert!(client.try_withdraw_own(&alice, &701).is_err());
        // Owner cannot take depositors' money.
        assert!(client.try_withdraw(&5_001).is_err());
        client.pause();
        // Withdrawals still work while paused.
        client.withdraw_own(&alice, &700);
        assert_eq!(client.depositor_balance(&alice), 0);
        assert_eq!(client.balance(), 5_900);
        client.withdraw_own(&bob, &400);
        assert_eq!(client.depositor_balance(&bob), 500);
        assert_eq!(client.total_deposits(), 5_500);
    }
}
