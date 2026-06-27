import { existsSync, path } from "../deps.ts";
import { getOptions } from "../options.ts";
import * as localStorage from "../localStorage.ts";
import { Params, Options } from "../types.ts";

const whitelist = [
  "port",
  "host",
  "publicPort",
  "publicHost",
  "apiToken",
  "fullAccessToken",
  "syncServer",
  "syncDatabase",
  "syncUser",
  "syncPassword",
  "target",
  "quiet",
];

// Set a config value or view current config.
export default async function config(params: Params, cmdOpt: Options) {
  let currentConfig = { };
  const options = getOptions();

  if (cmdOpt.help) {
    console.log(configHelp);
    Deno.exit(0);
  }

  if (params.length === 0) {
    let {
      port,
      host,
      publicPort,
      publicHost,
      apiToken,
      fullAccessToken,
      syncServer,
      syncDatabase,
      syncUser,
      syncPassword,
      target,
      quiet,
    } = options;

    if (!apiToken) {
      apiToken = "";
    }
    if (!fullAccessToken) {
      fullAccessToken = "";
    }
    if (!syncServer) {
      syncServer = "";
    }
    if (!syncDatabase) {
      syncDatabase = "";
    }
    if (!syncUser) {
      syncUser = "";
    }
    if (!syncPassword) {
      syncPassword = "";
    }

    if (!cmdOpt["with-secrets"]) {
      apiToken = apiToken.replace(/.{20}$/, "...");
      fullAccessToken = fullAccessToken.replace(/.{20}$/, "...");
      // Fully redact syncPassword rather than reusing the tokens' "elide last
      // 20 chars" rule above: that rule keeps a prefix (and would reveal the
      // whole value for a password shorter than 20 chars), which isn't safe
      // for a password.
      syncPassword = syncPassword ? "..." : "";
    }

    if (cmdOpt.json) {
      console.log(JSON.stringify({
        port,
        host,
        publicPort,
        publicHost,
        apiToken,
        fullAccessToken,
        syncServer,
        syncDatabase,
        syncUser,
        syncPassword,
        target,
        quiet,
      }, null, 2));
    } else {
      console.log(`port: ${port}`);
      console.log(`host: ${host}`);
      console.log(`publicPort: ${publicPort}`);
      console.log(`publicHost: ${publicHost}`);
      console.log(`apiToken: ${apiToken}`);
      console.log(`fullAccessToken: ${fullAccessToken}`);
      console.log(`syncServer: ${syncServer}`);
      console.log(`syncDatabase: ${syncDatabase}`);
      console.log(`syncUser: ${syncUser}`);
      console.log(`syncPassword: ${syncPassword}`);
      console.log(`target: ${target}`);
      console.log(`quiet: ${quiet}`);
    }

    Deno.exit(0);
  }

  if (params.length !== 2) {
    console.error(configHelp);
    Deno.exit(1);
  }

  const key = params[0].toString();
  let val: string|number|boolean = params[1];

  if (whitelist.indexOf(key.toString()) === -1) {
    console.error(`Unrecognizd key "${key}". Run "marvin config -h" for help.`);
    Deno.exit(1);
  }

  if ((key === "port" || key === "publicPort") && typeof val !== "number") {
    console.error(`Invalid port "${val}" (expected a number). Use "marvin config -h" for help.`);
    Deno.exit(1);
  }

  if (key === "target" && val !== "desktop" && val !== "public" && val !== "default") {
    console.error(`Invalid target "${val}". Expected "desktop", "public", or "default". Use "marvin config -h" for help.`);
    Deno.exit(1);
  }

  if (key === "quiet") {
    if (val === "true") {
      val = true;
    } else if (val === "false") {
      val = false;
    } else {
      console.error(`Invalid quiet "${val}" (expected true or false). Use "marvin config -h" for help.`);
      Deno.exit(1);
    }
  }

  localStorage.setItem(key, JSON.stringify(val));
  if (!options.quiet) {
    console.log(`Saved ${key}`);
  }
  Deno.exit(0);
}

export const configHelp = `
marvin config # View current options
marvin config <key> <val> # Set key to val

PROPERTIES:
    marvin config port <port>
        Use the given port when connecting to the desktop app's local API
        server. This has no effect when using the public API. Be sure to use
        the same value you put in the desktop app's API strategy settings.

        The default port is 12082.

    marvin config host <address>
        Use the given address when connecting to the desktop app's local API
        server. This has no effect when using the public API. Be sure to
        configure the "listen" setting in the desktop app's API strategy
        settings if using a value other than localhost here (i.e. you'll
        probably need to use "0.0.0.0").

        The default host is "localhost".

    marvin config apiToken <your api token>
        Use the given API token by default so that you don't have to enter it
        with each use of marvin-cli. This is stored in marvin-cli.json in your
        config dir. This is $XDG_CONFIG_HOME or ~/.config on linux,
        ~/Library/Preferences on mac, or %APPDATA% on windows
        (C:\\Users\\you\\AppData\\Roaming).

        There is no default apiToken. marvin-cli will exit with an error
        unless you supply it with the --api-token option with each run, or here
        once.

    marvin config fullAccessToken <your full access token>
        Use the given full access token by default so that you don't have to
        enter it with each use of an API endpoint that requires it. This is
        stored in your config dir. See above for more info.

        There is no default fullAccessToken. marvin-cli will exit with an error
        if you try to use an endpoint that requires a fullAccessToken unless
        you supply it with the --full-access-token option with each run, or
        here once.

    marvin config syncServer <url>
    marvin config syncDatabase <name>
    marvin config syncUser <user>
    marvin config syncPassword <password>
        Credentials for direct access to your Marvin CouchDB/Cloudant sync
        database. These are used by the "backup" command (and, eventually,
        "restore"), which read/write your data directly rather than through the
        public API. Find these values in the API strategy settings or at
        https://app.amazingmarvin.com/?api (look for syncServer,
        syncDatabase, syncUser, and syncPassword).

        These are stored in your config dir alongside the other settings.
        syncPassword is a secret and is elided from "marvin config" output
        unless you pass --with-secrets.

    marvin config target desktop|public|default Set "target" to "desktop" to
        tell marvin-cli to only connect to the
        desktop app's local API server (unless you run marvin-cli with the
        --public option).

        Set "target" to "public" to tell marvin-cli to only connect to the
        public API (unless you run marvin-cli with the --desktop option).

        Set "target" to "default" to tell marvin-cli to forget whatever other
        "target" option you previously told it to use.

    marvin config quiet true|false
        If true, then marvin-cli will suppress diagnostic output.

OPTIONS:
  --json
      When using "marvin config --json", your config settings are printed in
      JSON instead of "key: value" lines.

  --with-secrets
      When using "marvin config --with-secrets", your apiToken and
      fullAccessToken are printed to stdout. Otherwise they are elided.
`.trim();
