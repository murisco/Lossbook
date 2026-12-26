#![no_std]
//! LossBook vault: one capped permission for a tax-loss-harvesting agent.
//!
//! Depositors fund an asset token and the owner sets a policy (agent, max
//! amount per harvest, minimum loss threshold in bps, expiry). Every deposit
//! is credited to its sender in a per-depositor ledger, and each depositor
//! can withdraw their own balance at any time (including while paused).
//! The agent may only record harvests inside those caps; the owner can pause
//! and withdraw only the owner's own credit plus any unallocated funds.
//! Swap execution happens through the agent's venue adapter (Soroswap); this
//! contract is the on-chain enforcement + receipt layer.

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, symbol_short, token, Address, Env,
    Symbol,
};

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
        client.initialize(&owner, &token_addr, &agent, &1_000, &1_000, &1_800_000_000);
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
