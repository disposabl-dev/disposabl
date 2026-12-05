const root = "/var/tmp/disposabl-run-ready";
const android = `${root}/image/android`;
const ios = `${root}/image/ios/restore.sh`;
const androidCmd = `LD_LIBRARY_PATH=${android}/lib ${android}/sdk/platform-tools/adb -s emulator-5558`;
const guest = `DISPOSABL_CHECKPOINT_STATE=${root}/session/ios bash ${ios} guest`;
const sim = `${guest} exec /usr/bin/env X86SIM_APP_AOT=0 /usr/local/bin/disposabl-duo iphone-duo sim`;

const androidOperations = new Set(["install", "shell", "logcat", "get-state", "get-serialno", "version", "screenshot"]);
const iosOperations = new Set(["install", "launch", "terminate", "uninstall", "apps", "snapshot", "screenshot",
  "tap", "double-tap", "long-press", "swipe", "scroll", "type", "press", "home", "wait", "help"]);

const quote = (part: string) => "'" + part.replaceAll("'", "'\"'\"'") + "'";
const join = (parts: string[]) => parts.map(quote).join(" ");

export function deviceTransferPath(name: string) {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.(?:apk|ipa|tar\.gz|png)$/.test(name)) {
    throw new Error("Invalid device transfer file.");
  }
  return `/home/user/boat-device-${name}`;
}

export function deviceCommand(platform: "android" | "iphone-duo", args: string[], id: string) {
  if (!args.length || args.length > 40 || args.some(part => part.length > 4096 || part.includes("\0"))) {
    throw new Error("Invalid device arguments.");
  }
  const [operation, ...rest] = args;
  if (!(platform === "android" ? androidOperations : iosOperations).has(operation)) throw new Error("Unsupported device operation.");
  if (operation === "screenshot") {
    if (rest.length) throw new Error("Unexpected screenshot arguments.");
    const output = deviceTransferPath(`${id}.png`);
    if (platform === "android") return { command: `${androidCmd} exec-out screencap -p > ${quote(output)}`, output };
    const guestFile = `/tmp/disposabl-device-${id}.png`;
    return { command: `${sim} screenshot -o ${quote(guestFile)} && ${guest} download ${quote(guestFile)} ${quote(output)}`, output };
  }
  if (operation === "install") {
    const artifact = rest.at(-1) ?? "";
    const path = deviceTransferPath(artifact);
    if (platform === "android") {
      if (!artifact.endsWith(".apk") || rest.slice(0, -1).some(arg => !["-r", "-t", "-d", "-g"].includes(arg))) {
        throw new Error("Android install requires an APK and supported install flags.");
      }
      return { command: `${androidCmd} install ${join([...rest.slice(0, -1), path])}` };
    }
    if (rest.length !== 1 || !/\.(?:ipa|tar\.gz)$/.test(artifact)) throw new Error("iPhone install requires an app archive.");
    const guestFile = `/tmp/disposabl-device-${artifact}`;
    return { command: `${guest} upload ${quote(path)} ${quote(guestFile)} && ${sim} install ${quote(guestFile)}` };
  }
  return { command: `${platform === "android" ? androidCmd : sim} ${join([operation, ...rest])}` };
}
