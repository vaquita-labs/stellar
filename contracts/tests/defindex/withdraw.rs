//! DeFindex mints shares at the vault's exchange rate. The unit test mock mints 1:1.
//! Run both withdrawals from the same ledger with the local vaquita-pool Wasm.

use kanatoko::mainnet;
use kanatoko::soroban_sdk::{testutils::Ledger as _, token::Client as TokenClient, Vec};

mod vaquita_pool {
    use kanatoko::soroban_sdk;

    soroban_sdk::contractimport!(file = "../../target/wasm32v1-none/release/vaquita_pool.wasm");
}

const POOL: &str = "CDTTAZ3NK4MMDHK2C3I6LRDT4YADJZ2QXINKLKQNZUVX7OTUKQNCQGC4";
const VAULT: &str = "CB2U6PWS225PXWOAYGFIAWXYJBQHBWBQHEPC6NU2M257DKBRLBGMUPUZ";
const USDC: &str = "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75";
const PRINCIPAL: i128 = 10_0000000;
const LOCK_PERIOD: u64 = 30 * 86_400;

fn withdraw_after(elapsed: u64, expected_payout: i128) {
    mainnet()
        .cache("fixtures/defindex-66027677.json")
        .offline()
        .run(|fork| {
            let e = fork.env();
            let pool = fork.contract(POOL);
            let vault = fork.contract(VAULT);
            let usdc = fork.contract(USDC);
            let _ = fork.replace_wasm(&pool, vaquita_pool::WASM);
            let vaquita_client = vaquita_pool::Client::new(e, &pool);
            let usdc_client = TokenClient::new(e, &usdc);
            let vault_client = TokenClient::new(e, &vault);

            // Only this local account is funded. The pool keeps its existing vault shares.
            fork.mock_all_auths();
            let alice = fork.local_account("savings-replay");
            fork.fund_local_account(&alice, 100_000_000);
            fork.invoke::<()>(&usdc, "trust", (alice.clone(),));
            fork.invoke::<()>(&usdc, "set_authorized", (alice.clone(), true));
            fork.invoke::<()>(&usdc, "mint", (alice.clone(), PRINCIPAL));

            let shares_before = vault_client.balance(&pool);
            let start = e.ledger().timestamp();
            let nonce = 1u64;
            vaquita_client.deposit(&alice, &nonce, &PRINCIPAL, &LOCK_PERIOD);
            assert_eq!(usdc_client.balance(&alice), 0);
            let shares = vault_client.balance(&pool) - shares_before;
            assert_eq!(shares, 9_7724493);

            e.ledger().set_timestamp(start + elapsed);
            let preview: Vec<i128> = fork.invoke(&vault, "get_asset_amounts_per_shares", (shares,));
            assert_eq!(preview.get(0), Some(10_0000128));

            vaquita_client.withdraw(&alice, &nonce);
            assert_eq!(usdc_client.balance(&alice), expected_payout);
            assert_eq!(vault_client.balance(&pool), shares_before);
        })
        .unwrap();
}

#[test]
fn withdrawal_one_second_early_returns_principal() {
    withdraw_after(LOCK_PERIOD - 1, PRINCIPAL);
}

#[test]
fn withdrawal_at_maturity_includes_the_period_reward() {
    withdraw_after(LOCK_PERIOD, 10_0068589);
}
