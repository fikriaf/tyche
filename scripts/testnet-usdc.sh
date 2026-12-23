#!/bin/sh
# Gives a testnet treasury 20 USDC: takes free test XLM from friendbot, swaps some on Stellar's
# testnet exchange, and sends the USDC on. Test money only. Needs stellar-cli.
set -e
[ $# = 1 ] || { echo "Usage: scripts/testnet-usdc.sh <treasury contract id>"; exit 1; }
usdc=USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5
contract=CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA
name=treasury-test-usdc
export STELLAR_NETWORK=testnet

stellar keys address $name >/dev/null 2>&1 || stellar keys generate $name --fund
me=$(stellar keys address $name)
stellar tx new change-trust --source $name --line $usdc
# 20 USDC for at most 20 XLM. Amounts have 7 decimals.
stellar tx new path-payment-strict-receive --source $name --send-asset native --send-max 200000000 \
  --destination "$me" --dest-asset $usdc --dest-amount 200000000
stellar contract invoke --id $contract --source $name --send=yes -- transfer --from "$me" --to "$1" --amount 200000000
