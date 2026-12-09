# OpenKey provider for pi

Use [OpenKey](https://openkey.ai) models in [pi](https://github.com/earendil-works/pi) with one OpenKey API key. Models from OpenAI, Anthropic, Google, DeepSeek and more, plus your own provider keys (BYOK), are available through one OpenAI-compatible endpoint.

## Install

```bash
export OPENKEY_API_KEY=sk-ok-...          # from https://openkey.ai/console/keys
pi install git:github.com/openkeyhq/pi-openkey-provider
pi --list-models openkey
pi --model openkey/openai/gpt-5-mini
```

To try it once without installing: `pi -e git:github.com/openkeyhq/pi-openkey-provider`.

## What the extension does

- Registers the `openkey` provider at `https://api.openkey.ai/v1` on pi's own OpenAI Chat Completions implementation, so streaming, tool calls and usage work the way they do for pi's built-in providers.
- Reads the models your key can reach from OpenKey's `GET /v1/models` when pi starts (at most 4 seconds; pi still starts without them) and again when pi refreshes its catalog. It offers only text models that take tools, because every pi turn carries tool definitions. Speech, embedding and image models are left out.
- Gives pi each model's context window, output limit, image input, reasoning support and price. That lets pi show what a session cost at OpenKey's list prices; your OpenKey console is the record of what was billed.

It adds no tools, commands or background work.

## Configuration

| Setting | Default | Purpose |
|---|---|---|
| `OPENKEY_API_KEY` | none | Your OpenKey API key (`sk-ok-…`) |
| `OPENKEY_PI_BASE_URL` | `https://api.openkey.ai/v1` | Another OpenKey endpoint, such as a regional one, in the `/v1` form. Used for both the model list and requests |

The extension does not read `OPENKEY_BASE_URL`. OpenKey's SDKs use that variable for the API root without `/v1`.

## Development

```bash
npm test                                   # offline tests, Node 22.19 or later
pi -e ./ --list-models openkey             # with OPENKEY_API_KEY set
```
