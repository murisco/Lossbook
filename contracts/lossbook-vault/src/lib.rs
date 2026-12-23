#![no_std]
//! LossBook vault: one capped permission for a tax-loss-harvesting agent.
//!
//! The owner deposits an asset token and sets a policy (agent, max amount per
//! harvest, minimum loss threshold in bps, expiry). The agent may only record
//! harvests inside those caps; the owner can pause or withdraw at any time.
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
        env.events().publish((symbol_short!("deposit"),), amount);
        Ok(())
    }

    /// Owner can always withdraw, including while paused (kill switch safety).
    pub fn withdraw(env: Env, amount: i128) -> Result<(), Error> {
        let owner = Self::require_initialized(&env)?;
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        owner.require_auth();
        let token_addr: Address = env.storage().instance().get(&DataKey::Token).unwrap();
        let client = token::Client::new(&env, &token_addr);
        if client.balance(&env.current_contract_address()) < amount {
            return Err(Error::InsufficientBalance);
        }
        client.transfer(&env.current_contract_address(), &owner, &amount);
        env.events().publish((symbol_short!("withdraw"),), amount);
        Ok(())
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
}
