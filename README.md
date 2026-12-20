# Personal Dotfiles

## Requirements

- Homebrew

## Setup

```sh
mkdir ~/.config
bash brew.sh
aqua i -a -l
bash install.sh
ya pkg install
bash microsandbox/build.sh
```

### Windows(WSL)

1. Install WSL2 with Debian
2. Install fonts manually
3. Copy WezTerm config to Windows .config directory

### Local env vars

```sh
touch $XDG_CONFIG_HOME/fish/conf.d/env.fish
```

```fish
set -gx SIDEKICK_CLI_NAME dev-msb-pi
set -gx DEV_MSB_SIGNING_KEY_PATH ~/.ssh/[signing-key]
```
