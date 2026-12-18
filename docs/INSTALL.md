# Install Tiller on Linux

Tiller packages target Ubuntu 24.04 on x86-64 (amd64) and ARM64 (arm64). Pi, Node.js, and the interface come with the app. Claude requires the official Claude Code CLI on your machine. [Claude Code setup](https://code.claude.com/docs/en/setup)

1. Download the `.deb` for your architecture from a [Tiller release](https://github.com/elroykanye/tiller/releases).
2. Open the download in your system's package installer and choose **Install**. You can also run `sudo apt install ./tiller_VERSION_ARCH.deb` from the download folder.
3. Open **Tiller** from the app menu. Press **Ctrl ,**, open **Settings → Accounts** to sign in with your subscriptions or add a provider key, then choose **Add project** from the project menu to select a Git folder.

A release's build provenance binds each package to its GitHub Actions workflow and source revision. With the GitHub CLI, verify the download before installing it.

```sh
gh attestation verify ./tiller_VERSION_ARCH.deb --repo elroykanye/tiller \
  --signer-workflow elroykanye/tiller/.github/workflows/package.yml \
  --source-ref refs/tags/vVERSION --deny-self-hosted-runners
```

[GitHub attestation verification](https://cli.github.com/manual/gh_attestation_verify)

The installed package lists third-party dependencies and their notices in `/usr/share/doc/tiller/copyright`.

## Upgrade or return to an earlier version

Quit Tiller and back up its data folder before changing versions. An installed copy uses `$XDG_DATA_HOME/tiller` or `~/.local/share/tiller`. Project folders stay where you opened them. To upgrade, install the newer package over the current one, then launch Tiller again.

For a rollback, quit Tiller and reinstall the earlier package with `sudo apt install --allow-downgrades ./tiller_VERSION_ARCH.deb`. Retain the pre-upgrade backup. An older app may need that backup if the newer app changed the workspace data format.

Source checkouts normally use the repository's `runtime/` directory. Use **Settings → Workspace backup** to export and import when moving from a source build. Approved image snapshots remain in the source profile's private image library. [Workspace backups](USER-GUIDE.md#back-up-a-workspace)

## Upgrading from 0.1 to 0.2

Tiller 0.2 replaces the classic interface. Your projects, chats, runs and sign-ins carry over. Back up the data folder first, as above. The Command Center is gone: use the board, PA and the Records panel instead. See the [changelog](../CHANGELOG.md).
