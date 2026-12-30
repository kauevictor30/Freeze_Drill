# Freeze Drill

**Um teste de segurança para pools de empréstimo na Stellar.** Ele responde a uma pergunta: o que acontece com o dinheiro do pool se o emissor congelar ou confiscar o token dado como garantia?

[**Veja o vídeo** (1min47s, legendas em inglês, sem som)](https://cdn.jsdelivr.net/gh/kauevictor30/Freeze_Drill@main/docs/demo.mp4) · [Read in English](README.md) · [Detalhes técnicos, em inglês](docs/technical.md)

> Protótipo para o hackathon Stellar Hacks: Full Orbit. Não passou por auditoria. As transações acontecem só na testnet, com tokens sem valor.

## O problema

1. Uma pessoa deixa um token como garantia e pega dólares emprestados de um pool.
2. Alguns tokens, como os de títulos e fundos, permitem que o emissor **congele** ou **confisque** saldos.
3. Se o emissor fizer isso com o saldo do pool, a garantia trava ou some. **O pool não percebe e continua emprestando.**

Reproduzimos essa falha na testnet, com o mesmo contrato de pool que a Blend v2 usa na rede principal:

- [O emissor confisca a garantia](https://stellar.expert/explorer/testnet/tx/2047fd65304ee512f5ae74b70aa02dc9b7417ae2dbf223545c812d3141a39af4)
- [O devedor pega mais dinheiro mesmo assim](https://stellar.expert/explorer/testnet/tx/006c04c5a717da23d268f00485bf18ed17aa589a58b3783d2d6b23a11e82da34)

## O que o projeto faz

Ele lê a configuração de um pool, cria uma cópia no seu computador e testa quatro situações. Este é o resultado de um exemplo com US$ 85 mil em garantia e US$ 54,5 mil de dívida:

| Situação | Prejuízo que sobra para o pool |
|---|---|
| Tudo normal | zero |
| O emissor congela a garantia | US$ 54,5 mil |
| O emissor confisca a garantia | US$ 43,9 mil |
| Quem compraria a garantia não tem autorização para recebê-la | US$ 54,5 mil |

O prejuízo cai primeiro no fundo de proteção do pool, chamado de *backstop*.

O teste também responde quanto do token é demais: no exemplo, acima de **US$ 114.667** depositados, o pior caso não cabe mais no fundo. O motor roda o teste de novo nesse limite para confirmar.

O relatório do exemplo está [registrado na testnet](https://stellar.expert/explorer/testnet/tx/f15937cd75e75900750d3c8cb371532636c440f225d0c77641549565901c556c), no [contrato deste projeto](https://stellar.expert/explorer/testnet/contract/CCJ5SSGB3SCJVC2BU7ZCZ3OUJ2HCZAEKMXPBRNCS3OIZ4FLH3FWAPZ6N). Ao rodar o exemplo, a página encontra o registro pelo hash do relatório.

### Num pool que não é nosso

O [TestnetV2](https://stellar.expert/explorer/testnet/contract/CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF) é um pool público da Blend v2 na testnet. Nenhum token dele pode ser congelado ou confiscado. Testamos o que mudaria se ele aceitasse um que pode, com US$ 85 mil depositados e fator de garantia de 75%:

- **Antes:** nenhum token do pool tem esse risco.
- **Depois:** um congelamento deixa US$ 54,5 mil de dívida sem pagar, e um confisco deixa US$ 43,9 mil.
- **Limite:** acima de **US$ 303.859** depositados, o pior caso não cabe mais no fundo de proteção.

É uma simulação com um token de teste nosso, sobre a configuração lida em 29/12/2026. Nada foi enviado ao pool. [Teste você mesmo](#um-token-que-ainda-não-está-no-pool).

O Freeze Drill não protege um pool depois que o emissor age. Ele mostra os números **antes** de aceitar o token, quando ainda dá para recusar ou baixar o limite.

### Os quatro cenários, ao vivo

Repetimos os quatro cenários na testnet, cada um num pool próprio, com 200 mil tokens de teste em garantia e dívida de 11 mil USDC de teste:

| Pool | Evento | Novo empréstimo | Liquidante paga | Liquidante saca | Dívida que ninguém paga |
|---|---|---|---|---|---|
| [Tudo normal](https://stellar.expert/explorer/testnet/contract/CAMJIFXL63RK6HXIALS3U65UDWLXV5IDNEY6KA7NMPQUUS77OOVOVUPA) | nenhum | [aceito](https://stellar.expert/explorer/testnet/tx/655562eb37e48581a1d69cdff0f59892ad7bcbd0d3df279fe4c3c8cdf2040f5b) | [11.000](https://stellar.expert/explorer/testnet/tx/9dd01722e86b154c045fb8a5de8958bb21830e5abe92f844c9885f8cf28a5b92) | [tudo](https://stellar.expert/explorer/testnet/tx/88d8ed3621514aa51adbdc6fcb9ac14817076eb5e23e4246d79fbcb0d0b9c983) | 0 |
| [Congelamento](https://stellar.expert/explorer/testnet/contract/CBAZYIWHXCCPJBV4K2CRMSBBXIOLARGGMMF6B52BWYRHYG3NJXIEEMJL) | [feito](https://stellar.expert/explorer/testnet/tx/712165a3e5c205f50e34b997dd70870785fd55e050a1343297aa4e5500ea8301) | [aceito](https://stellar.expert/explorer/testnet/tx/6f805b6d5c1f090dec7178eaa872bbcc240bda57524061a50c9326039e2e1b35) | [0](https://stellar.expert/explorer/testnet/tx/08381382deeb52ff7475a05c726f89e252036985cd864dcf11c5089c93ee2a6b) | nada, erro 11 | **11.000** (100%) |
| [Confisco](https://stellar.expert/explorer/testnet/contract/CD7O6QJNNU4QBQLGUG4GWN3LRGSLQK654BXC6J45RACBERWGA7Q65LGM) | [feito](https://stellar.expert/explorer/testnet/tx/c25b55e87fabdfb20a4a38eebc242e27cee590e226d4bc96f2bcac176521cee4) | [aceito](https://stellar.expert/explorer/testnet/tx/a135fece5080db66e3f7bc3383763afa37b942ad83a27a0fe99ab5101efeb3a0) | [2.090](https://stellar.expert/explorer/testnet/tx/570760e51d08b52c97256cc47a40c8b7e9451fc1d6595d2e9f30e3f5335db57f) | [35.000 de 200.000 tokens](https://stellar.expert/explorer/testnet/tx/664e7171cb9129638aa4b4d2c501b4180d726c40a95b7c8fdbd999e7877a9236) | **8.910** (81%) |
| [Liquidante sem autorização](https://stellar.expert/explorer/testnet/contract/CBP6RQF2NWL5KBFF7D6RE3JR7GRS47FCWFDCHPJVZTLN3RMRMUILGP4Z) | [feito](https://stellar.expert/explorer/testnet/tx/19d1c043a7939bbae995b8eb8a29719b581a1dba27512a6b974367e0826472f9) | [aceito](https://stellar.expert/explorer/testnet/tx/f6dc76ee4fe6a767cb309022c17368adbdb4f27c83c51033802f8bab62a35a91) | [0](https://stellar.expert/explorer/testnet/tx/0182ad103225f315f0d482d1fdb05ad58fe3fa9bb65b1fecd381d433cdceadff) | nada, erro 11 | **11.000** (100%) |

**A simulação previu esse resultado:** 80,5% da dívida sem pagamento após o confisco, contra 81% na testnet, e os mesmos 0% e 100% nos outros cenários. Controlamos todas as contas e o oráculo de preço de teste. Os passos estão em [`liquidation.json`](testnet/deployments/liquidation.json).

### Saques que falharam na rede

O "erro 11" da tabela vem da simulação feita antes do envio, então aqueles saques não chegaram à rede. Para ter uma recusa que qualquer um possa conferir, simulamos o saque de um **depositante**, deixamos o emissor agir e só então enviamos a transação. Foi em [outro pool](https://stellar.expert/explorer/testnet/contract/CDZPYJGCGUAOTDJX6RCCNZHYCWLMXOK67KIP4OLFBDT6YK2TEVCTVRYR):

| O emissor | Saque enviado depois | Erro no contrato do token |
|---|---|---|
| [congela o pool](https://stellar.expert/explorer/testnet/tx/95449f079bd52bbfcbd9a4af745168623cd4ef990fa66e4fd31578f1e322a79c) | [falhou](https://stellar.expert/explorer/testnet/tx/aa48350649e999088ab9a3ca8807cd40154ff42ce8d9df5619f4359c66e791da): 1.000 tokens | `BalanceDeauthorizedError` (#11) |
| [confisca tudo, menos 25 mil tokens](https://stellar.expert/explorer/testnet/tx/d1864245260fe77f41adc41e9503a23de7727ead85f6869ffb10e02e2d67cc0b) | [falhou](https://stellar.expert/explorer/testnet/tx/eafccbb1dc82e2ff46167d7eeba488705b1f8769672ffd0e5fd55bcb82ffb41a): 30.000 tokens | `BalanceError` (#10) |

Para ver o motivo de cada falha, rode `sororewind <hash da transação>`. A [sororewind](https://crates.io/crates/sororewind) é outra ferramenta do mesmo autor. Só funciona enquanto a rede ainda guarda a transação, cerca de uma semana. Os passos estão em [`refused-withdrawals.json`](testnet/deployments/refused-withdrawals.json).

**Para quem é:** quem administra um pool e quer saber o risco de um token antes de aceitá-lo como garantia. O token não precisa estar no pool ainda.

## Use pela página

**[Abra a demonstração online](https://freeze-drill.vercel.app/)** e clique em **Usar um exemplo**. Não precisa instalar nada. Você também pode colar o endereço de um pool, ou abrir **Testar um token antes de listar** para testar um token que o pool ainda não tem. A página está em português e inglês.

### No seu computador

Com Docker, em computadores Intel ou Apple Silicon, sem compilar nem clonar nada. Rode e abra http://localhost:4173:

```bash
docker run --rm -p 4173:4173 ghcr.io/dione-b/freeze-drill
```

Ou a partir do código, com o [Rust](https://rustup.rs) e o [Node.js](https://nodejs.org) 22.18 ou mais novo:

```bash
cd web
npm start
```

A partir do código, a primeira execução demora mais, porque compila o motor. Para construir a imagem você mesmo, use `docker build -t freeze-drill .`. O CI só [publica a imagem](.github/workflows/image.yml) se ela gerar o mesmo relatório registrado na testnet.

## Use pelo terminal

O exemplo já vem no repositório:

```bash
cd engine
cargo run -- configs/testnet-rwa.json --asset RWATEST
```

A primeira execução demora mais, porque baixa e compila as dependências. O resultado é um relatório em JSON. Em cada situação, a lista `failures` mostra o que deu errado:

| No relatório | Significa |
|---|---|
| `books_overstate_collateral` | o pool acha que tem mais garantia do que tem |
| `borrow_accepted_after_event` | o pool continuou emprestando depois do problema |
| `liquidator_cannot_exit` | quem comprou a garantia não conseguiu sacá-la por inteiro |
| `bad_debt` | sobrou dívida que ninguém pagou |

### Outro pool da testnet

Este passo só lê dados públicos: não envia transações nem pede chaves.

```bash
# 1. Leia o pool
cd reader
npm install
npm run --silent read -- ENDERECO_DO_POOL > ../pool.json

# 2. Rode o teste
cd ../engine
cargo run -- ../pool.json --asset CODIGO_DO_TOKEN
```

- `--c-factor 0.75` testa um token que o pool ainda não aceita como garantia. Aqui, cada US$ 100 em tokens contam como US$ 75.
- `--network mainnet`, no passo 1, lê um pool da rede principal. É experimental: o projeto foi [feito e testado só na testnet](docs/adr/0001-testnet-only.md).
- `--suggest-cap` mostra o limite de depósito em vez do relatório.
- `MAINNET_RPC_URL` e `TESTNET_RPC_URL` definem o seu próprio servidor RPC. Se ele não responder, o leitor tenta os públicos.

### Um token que ainda não está no pool

Na página, cole estes valores:

| Campo | Valor |
|---|---|
| Endereço do pool | `CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF` |
| Token, em **Testar um token antes de listar** | `BONDTEST:GAXALJJ72HSTOBZETML6AKI2HO52PAQ3EDXGILROWZ4PF2S7QCBIOUWY` |
| Preço | `2.50` |

No terminal, informe o token e um preço ao ler o pool:

```bash
cd reader
npm run --silent read -- CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF \
  --candidate BONDTEST:GAXALJJ72HSTOBZETML6AKI2HO52PAQ3EDXGILROWZ4PF2S7QCBIOUWY --price 2.50 > ../pool.json
cd ../engine
cargo run -- ../pool.json --asset BONDTEST --c-factor 0.75
```

O relatório avisa que o token não está no pool e mostra o preço informado. O fator de garantia você precisa escolher, porque é essa decisão que está em teste.

O pool muda com o tempo, e os números também. Para obter os que aparecem acima, use a leitura salva, `configs/testnet-v2-bondtest.json`, no lugar de `../pool.json`.

## Repita o ataque na testnet

```bash
cd testnet
npm install
rm deployments/testnet.json   # remove os endereços do autor, para você criar os seus
npm run stack                 # instala os contratos e envia os que faltarem na rede
npm run pool                  # cria um pool com um empréstimo
npm run drill                 # congela e confisca a garantia
npm run refused               # envia dois saques que falham, num pool novo
npm run liquidation           # roda os quatro cenários até o fim, em cerca de 45 minutos
```

As contas de teste são criadas automaticamente. Cada pool serve para um só ataque, porque o confisco não pode ser desfeito. Para repetir, rode `npm run pool` e `npm run drill`. A liquidação cria os próprios pools e, se for interrompida, continua de onde parou.

## Limites

- Tudo aqui rodou na testnet. Ler um pool da rede principal é possível, mas os nossos testes não cobrem isso.
- O teste usa uma cópia nova do pool, não as posições reais dos usuários.
- Os valores e a queda de preço são hipóteses, não previsões.
- Só funciona com pools da Blend v2 e tokens clássicos da Stellar.
- Para um token fora do pool, quem informa o preço é você.
- O teste considera os poderes que o emissor tem hoje. Ele pode ativá-los depois, a menos que a conta esteja travada (`AUTH_IMMUTABLE`).
- O registro prova que um relatório não mudou, não que ele está certo.

## Pastas

| Pasta | Conteúdo |
|---|---|
| `reader/` | lê a configuração de um pool |
| `engine/` | faz a simulação e gera o relatório |
| `web/` | página para usar o teste |
| `registry/` | contrato que registra o hash de cada relatório, para provar que ele não mudou |
| `testnet/` | repete o ataque na testnet e registra relatórios |
| `spike/` | primeiros experimentos |
| `docs/` | detalhes técnicos |

## Testes automáticos

```bash
(cd engine && cargo test && cargo build --release)
(cd registry && cargo test)
(cd reader && npm install && npm test)
(cd web && npm install && npm test)   # depende do motor compilado e do leitor instalado
```

Para testar o registro sem publicar nada, use uma rede Stellar local. Você precisa do Docker e da [`stellar-cli`](https://developers.stellar.org/docs/tools/cli) 30 ou mais nova.

```bash
docker run --rm -d -p 127.0.0.1:8000:8000 stellar/quickstart:testing --local --enable rpc,horizon --limits unlimited
(cd registry && stellar contract build)
(cd engine && cargo run -- configs/testnet-rwa.json --asset RWATEST > ../relatorio.json)
cd testnet && STELLAR_NETWORK=local npm run register -- ../relatorio.json
```

Ao reiniciar a rede local, apague `testnet/deployments/local.json`: os contratos anteriores não existem mais.

## Licença

AGPL-3.0, a mesma da Blend v2.
