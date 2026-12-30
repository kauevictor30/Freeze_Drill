# Spike: poderes do emissor na Blend v2

Roda sobre `blend-capital/blend-contracts-v2` (commit `0bf9b74d`, licença AGPL-3.0).

```bash
git clone https://github.com/blend-capital/blend-contracts-v2 && cd blend-contracts-v2
git checkout 0bf9b74d22affa230554c0422d29936011c61e75
git apply ../spike/token.patch            # liga as flags de congelar e confiscar nos SACs de teste
cp ../spike/test_issuer_powers.rs test-suites/tests/
make build
cargo test -p test-suites --test test_issuer_powers -- --nocapture
```
