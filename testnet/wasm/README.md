# Contracts used by `npm run stack`

The script uploads these files only if the network does not have them. It checks each SHA-256 against the list in [`src/stack.ts`](../src/stack.ts) first.

| Files | Source |
|---|---|
| `pool`, `poolFactory`, `backstop`, `emitter`, `comet`, `cometFactory` | [`blend-contract-sdk` 2.25.0](https://crates.io/crates/blend-contract-sdk/2.25.0), copyright (c) 2025 Blend |
| `oracle` | the test oracle in [`sep-40-oracle` 1.4.0](https://crates.io/crates/sep-40-oracle/1.4.0), by Script3 |

Both packages are published under the MIT license:

> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

The installation recorded in [`testnet.json`](../deployments/testnet.json) used other builds of `comet` and `oracle`, which were already on testnet. The other five are the same.
