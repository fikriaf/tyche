# Tyche brand kit

How Tyche looks and speaks, and the files to use. [`index.html`](index.html) shows the same as a page: open it in a browser.

## What it stands for

**Tagline:** Keep your digital dollars safe.

**In one sentence:** A vault for your USDC, built with quantum computers in mind.

- **The owner decides.** Your key controls the money. The agent can only ask, inside limits you set. Every picture and sentence should make clear who holds the key.
- **Calm and clear.** Say what happens, then what to do. No alarm and no hype, also when something goes wrong.
- **Honest about the gaps.** Say what isn't safe as clearly as what is.

The Greeks had a goddess called Tyche, who looked after the fortune of a city. She is often shown with a city wall as her crown. Our vault wears one too, and our pages end at a wall.

## Logo

Three slanted bars with cut ends, and the name. Use both together wherever there is room. Use the bars alone where the name is already there or space is tight: a browser tab, an avatar, an app icon.

| Ground | Version | Contrast |
|---|---|---|
| Dark (`#141213`, `#1d1a1b`) | Orange. The first choice | 6.0 and 5.6 |
| A picture, on a dark and quiet part | White | Check it: at least 4.5 |
| Light (`#f6f1ee`, white paper) | Black | 18.7 and 21.0 |
| Ember (`#ff5a36`) | Black, never white | 6.8 |
| Gold (`#ffc14d`), only about Base | Black | 13.0 |

**Clear space:** one bar's width on every side. That is a fifth of the logo's height, and about the space between the bars and the T.

**Smallest size:** the bars alone 16 px high, where the gap between them is one pixel wide. With the name 24 px high (95 px wide): below that, the opening in the e closes.

**Don't**

- stretch it, squeeze it or stand it upright. Bars and letters lean by the same 10.2 degrees
- give the bars their own colours
- add a glow, a shadow or an outline
- put it on a busy part of a picture
- type the name next to the bars. Use the file

A single slanted bar with a cut end works as a shape. Never put exactly three together: that is the logo.

## Colours

Most of a page is dark and quiet. Ember is money in the treasury, gold is money on other chains. If neither is there, use neither, except for the logo and the main button. [`colours.css`](colours.css) has them as CSS variables.

| Colour | Hex | What it is for | On ground | On raised |
|---|---|---|---|---|
| Ground | `#141213` | The page | | |
| Raised | `#1d1a1b` | Cards, the menu, the footer | | |
| Popover | `#262223` | What floats above a card | | |
| Text | `#f6f1ee` | Headlines and text. The light ground in documents | 16.6 | 15.4 |
| Soft | `#b9aeaa` | Text that comes second | 8.6 | 8.0 |
| Ember | `#ff5a36` | The logo, the main button, money in the treasury | 6.0 | 5.6 |
| Ember text | `#ff8a6b` | Links and small icons | 8.1 | 7.5 |
| Gold | `#ffc14d` | Money on other chains, warnings, the focus ring | 11.5 | 10.7 |
| Ink | `#160503` | Text on ember (6.4) and on gold (12.3) | | |
| Success | `#7fd6a3` | Something worked | 10.7 | 9.9 |
| Frozen | `#a8cbe3` | Transfers are frozen, and notes | 10.9 | 10.1 |
| Error | `#ff9db4` | Something failed. Pink, so it never looks like money | 9.5 | 8.8 |

The numbers are contrast ratios by the WCAG formula. Text needs 4.5, large text and icons 3. White on ember has only 3.1 and orange on off-white 2.8, so we use neither.

## Type

| Use | Font | How |
|---|---|---|
| Headlines | Plus Jakarta Sans, 300 | 32 to 62 px, line 1.18, words 0.08em wider. The first one on a page is larger. Light and open, never bold |
| Text | Plus Jakarta Sans, 400 | 16 to 19 px, line 1.6, words 0.04em wider, up to about 75 letters wide |
| Buttons and names | Plus Jakarta Sans, 600 | The size of the text around them, never all capitals |
| The name in the logo | Oxanium ExtraBold, leaned like the bars | Only in the logo. The files hold shapes, so you don't need the font |

Both are free under the SIL Open Font License 1.1: [Plus Jakarta Sans](https://github.com/tokotype/PlusJakartaSans) and [Oxanium](https://github.com/sevmeyer/oxanium). If you pass on the font file in `fonts/`, [its licence](fonts/OFL-plus-jakarta-sans.txt) goes with it.

## 3D look

In 3D, Tyche is a vault built like a castle: dark metal, worn edges, a crown of battlements. The heat is always inside.

- **The logo is cooled lava:** dark broken rock, thin fire in the cracks and a cold light on the outline. The fire stays in the cracks: no drips and no sparks.
- **The glow stays restrained.** The outline must stay readable. If you half close your eyes and lose the three bars, turn the glow down.
- **Light tells the story.** Orange light is money in the treasury and gold is money on other chains. When transfers freeze, the vault goes dark and cold blue.
- **Metal needs something to reflect:** one large warm light above, a tall cool strip on one side, a thin warm one on the other, and ember from behind.
- **Leave a quiet side.** The object takes one side, the text the other. Text never runs over the bright part.
- **Buttons are liquid glass:** a see-through surface that slightly bends what is behind it, with a bright edge. The label must stay readable on anything that scrolls past.
- **Flat comes first.** The 3D logo is a picture. Headers, icons and documents use the flat files.

## Voice

Short words, one thought per sentence. Talk to "you". Say what happened, then what to do. A number beats an adjective.

| Before | After |
|---|---|
| A post-quantum smart account for stablecoin custody | Keep your digital dollars safe. |
| Automated cross-chain liquidity rebalancing | Running low? It tops you up. |
| Compromised agent credentials are mitigated by on-chain policy enforcement | What if someone steals the agent's key? They can only send to wallets you approved, up to the limits you set. |
| Error: insufficient balance, operation aborted | Your treasury is empty. Add USDC and the agent can start. |
| Warning! Suspicious activity detected! Act now! | If it wasn't you, freeze transfers. |

- **One name for each thing:** treasury, owner key, agent, wallet, refill, limits, freeze. Say "digital dollars" to someone new and "USDC" where money moves.
- **How we write it:** Tyche, with one capital. Sentence case for titles and buttons. A button says what it does: "Freeze transfers", not "Submit". No long dashes, no exclamation marks, no words in all capitals.

## What we never claim

Tyche is a hackathon project on test money. Wherever the tagline stands on a page that offers the product, that page also says: it runs on test money for now.

| Don't say | Because | Say |
|---|---|---|
| Audited, certified, proven secure | There was no professional audit. The proofs cover the contract's rules and are no replacement for one | This has had no professional audit. Do not put real money in it. |
| Unhackable, nobody can steal it | Whoever takes the owner's key can take everything | Someone who steals the agent's key can only send to wallets you approved, up to your limits. |
| Fully quantum-safe, quantum-proof | Only the orders to the treasury on Stellar are. The wallets on other chains, Circle's bridge signatures, Stellar's validators and the account that pays the fees are not | The treasury only opens for keys made to resist quantum computers. |
| Nobody can freeze your money | Circle can freeze any USDC balance, this one too | Only your owner key can withdraw. Circle, which issues USDC, can still freeze a balance. |
| Live, ready for your savings | It runs on a local network and on testnet. On testnet the agent has not yet run by itself | Early preview. It runs on test money for now. |
| Trusted by, in partnership with | There are no customers or partners. Stellar, Circle and Base are what we build on | Built on Stellar. Uses Circle's bridge to reach Base. |

The facts are in the project's [README](../../README.md#security) and [SECURITY.md](../../SECURITY.md). If they change, change this list too.

## Files

| What | Files |
|---|---|
| Logo with the name | [`logo.svg`](logo/logo.svg), [`logo-white.svg`](logo/logo-white.svg), [`logo-black.svg`](logo/logo-black.svg), and as PNG, 2000 px wide: [orange](logo/logo-2000.png), [white](logo/logo-white-2000.png), [black](logo/logo-black-2000.png) |
| Bars alone | [`icon.svg`](logo/icon.svg), [`icon-white.svg`](logo/icon-white.svg), [`icon-black.svg`](logo/icon-black.svg), and as PNG: orange [512](logo/icon-512.png) and [1024](logo/icon-1024.png), white [512](logo/icon-white-512.png) and [1024](logo/icon-white-1024.png), black [512](logo/icon-black-512.png) and [1024](logo/icon-black-1024.png) |
| Name alone, only next to large bars | [`wordmark.svg`](logo/wordmark.svg) |
| Avatar, 1024 px, fits a circle | [`avatar.png`](images/avatar.png) |
| Link preview, 1280 x 640 px | [`social-preview.jpg`](images/social-preview.jpg) |
| Pictures from the front page | [`logo-in-lava.jpg`](images/logo-in-lava.jpg), [`machine.jpg`](images/machine.jpg) |
| Colours | [`colours.css`](colours.css) |
| Font | [`plus-jakarta-sans-latin-wght-normal.woff2`](fonts/plus-jakarta-sans-latin-wght-normal.woff2) |

The site uses its own copies of `icon.svg`, `logo.svg` and `wordmark.svg`, in `frontend/public/`. All PNGs of the logo have a transparent ground.
