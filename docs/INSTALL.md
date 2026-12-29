# Install Tiller on Linux

Tiller 0.2.1 ships as a desktop app for Ubuntu 24.04 on amd64 and arm64. The package includes Pi, the agent that works on your requests, and its Node.js runtime. APT installs Git, Bubblewrap and the other system dependencies. You need a model account or API key to send a request.

Already using Tiller? [Back up your data before changing versions](#upgrade-or-return-to-an-earlier-version).

## Choose a package

Open a terminal and run `dpkg --print-architecture`. Download the file matching the result from [release v0.2.1](https://github.com/elroykanye/tiller/releases/tag/v0.2.1).

| Result | Download |
| --- | --- |
| `amd64` (Intel or AMD x86-64) | [tiller_0.2.1_amd64.deb](https://github.com/elroykanye/tiller/releases/download/v0.2.1/tiller_0.2.1_amd64.deb) |
| `arm64` (64-bit ARM) | [tiller_0.2.1_arm64.deb](https://github.com/elroykanye/tiller/releases/download/v0.2.1/tiller_0.2.1_arm64.deb) |

If you see another result, neither package matches your machine. See [building from source](DEVELOPMENT.md#local-setup) for development requirements.

## Verify the download

Open a terminal **in the folder containing the download**. Run the commands below in the same terminal. The first line selects the package for your machine.

```sh
package="./tiller_0.2.1_$(dpkg --print-architecture).deb"
sha256sum "$package"
```

Compare the entire first field with the SHA-256 digest of the matching release asset.

**amd64**

```text
0c4e7ebd440098b619b1e2eed08f5c8dac2b2c1dd4ab146872e782a6df7f70f1
```

**arm64**

```text
dafddbf751fd2d3f0b9b4e067b09a84729ed50392eace754c9d9ef43256aa1a5
```

A matching digest identifies the file. To check who built it, use a signed-in [GitHub CLI with attestation support](https://cli.github.com/manual/gh_attestation_verify). This checks GitHub's signed build record against the packaging workflow, tag and exact source commit.

```sh
gh attestation verify "$package" --repo elroykanye/tiller \
  --signer-workflow elroykanye/tiller/.github/workflows/package.yml \
  --source-ref refs/tags/v0.2.1 \
  --source-digest 105e6c53ff642eb54683497ee8ccc1c43a08992e \
  --deny-self-hosted-runners
```

If the digest differs or verification fails, stop before installing. Check the filename and release version. A missing attestation command means you need a newer GitHub CLI to perform this check.

## Install and start

Open the verified file in Ubuntu's package installer and select **Install**, or run this in the same terminal.

```sh
sudo apt install "$package"
```

Check the installed version with `/usr/bin/tiller --version`. Expect `Tiller 0.2.1`. Open **Tiller** from the app menu as your regular user.

1. Press **Ctrl+,** and open **Accounts**. Sign in to ChatGPT or Claude, or choose **Add key** for your provider and **Save**. For a Claude subscription, install the [Claude Code CLI](https://code.claude.com/docs/en/setup) first.
2. Check **Settings → Models** for a model you can use. Unlock your desktop keyring to keep credentials available after a restart.
3. [Start a chat in a sample project](USER-GUIDE.md#your-first-project). You can check the answer against a single line of text.

If APT cannot find the file, check that your terminal is in the download folder and the browser kept the original filename. If a dependency cannot be installed, check your Ubuntu version and the exact dependency APT names before continuing.

The installed third-party notices are in `/usr/share/doc/tiller/copyright`.

## Upgrade or return to an earlier version

Quit Tiller first. Copy the whole data folder to a private backup location. By default it is `~/.local/share/tiller`, or `$XDG_DATA_HOME/tiller` if you set an absolute XDG data directory. Back up project folders separately. A [workspace export](USER-GUIDE.md#back-up-a-workspace) only covers a subset of this data.

To upgrade, verify the new release package and install it over the current one. Reopen a known project and check its chat history before discarding any backup.

To roll back, quit Tiller and save the newer data separately. Verify the earlier package against **its own** release. For example, to return from 0.2.1 to [0.2.0](https://github.com/elroykanye/tiller/releases/tag/v0.2.0), run this from the folder containing the earlier package.

```sh
sudo apt install --allow-downgrades "./tiller_0.2.0_$(dpkg --print-architecture).deb"
```

A downgrade changes the app only. If the older version cannot read the newer profile, quit and restore the matching pre-upgrade backup. Keep both copies until you have checked your data.

Source builds normally use the checkout's `runtime/` directory. To move chat records between a source build and the installed app, use **Settings → Workspace backup**. Keep the original profile if you need image attachments or Pi session history.

## Upgrading from 0.1 to 0.2

In 0.2, open **Board** for teams, **PA** for your assistant and **Records** for project activity. These replace the old Command Center. See the [changelog](../CHANGELOG.md) for the other interface changes.
