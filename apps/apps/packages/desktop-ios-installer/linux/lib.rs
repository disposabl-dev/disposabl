//! @disposabl/desktop-ios-installer on Linux and Windows.
//!
//! Spawns the bundled `disposabl-ios-helper` binary (placed beside the app executable)
//! and bridges newline-delimited JSON requests/events over stdin/stdout so the painted
//! desktop UI gets live USB/Wi-Fi iPhone discovery, Apple Account sign-in, and IPA install.

use exact_painted::package::{json, Context, Json, Notifier, Package, Reply};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{Arc, Mutex};

const HELPER_TOPIC: &str = "desktop-ios-installer.desktopHelperStatus";

struct PendingMap {
    next_id: u64,
    waiters: HashMap<u64, Reply>,
    latest_status: Option<Json>,
}

struct RunningHelper {
    child: Child,
    stdin: ChildStdin,
}

pub struct DesktopIosHelper {
    context: Context,
    helper: Option<RunningHelper>,
    pending: Arc<Mutex<PendingMap>>,
    boot_error: Option<String>,
}

fn find_helper_binary() -> Option<PathBuf> {
    let bin_name = if cfg!(target_os = "windows") {
        "disposabl-ios-helper.exe"
    } else {
        "disposabl-ios-helper"
    };
    if let Ok(custom) = std::env::var("DISPOSABL_IOS_HELPER_PATH") {
        let p = PathBuf::from(custom);
        if p.is_file() {
            return Some(p);
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let candidate = dir.join(bin_name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

fn unavailable_status(error: &str) -> Json {
    json!({
        "supported": true,
        "scanning": false,
        "devices": [],
        "selectedUdid": "",
        "selectedName": "",
        "selectedTransport": "",
        "signing": "idle",
        "signingAvailable": false,
        "appleSignedIn": false,
        "downloadPercent": 0,
        "installPercent": 0,
        "installed": false,
        "installedBuild": 0,
        "updateAvailable": false,
        "activeSlug": "",
        "error": error,
        "authStage": "",
        "authPrompt": "",
    })
}

impl DesktopIosHelper {
    fn ensure_started(&mut self) -> Result<(), String> {
        if self.helper.is_some() {
            return Ok(());
        }
        let Some(path) = find_helper_binary() else {
            let msg = "Desktop iPhone installer helper binary was not found beside Disposabl.".to_owned();
            self.boot_error = Some(msg.clone());
            return Err(msg);
        };
        let mut cmd = Command::new(&path);
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        let mut child = cmd
            .spawn()
            .map_err(|e| format!("Could not start iPhone installer helper: {e}"))?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "iPhone installer helper stdin unavailable.".to_owned())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "iPhone installer helper stdout unavailable.".to_owned())?;

        let pending = self.pending.clone();
        let notifier: Notifier = self.context.notifier();
        std::thread::spawn(move || {
            let reader = BufReader::new(stdout);
            for line in reader.lines() {
                let Ok(line) = line else {
                    break;
                };
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let Ok(msg) = trimmed.parse::<Json>() else {
                    continue;
                };
                if msg.get("event").and_then(|v| v.as_str()) == Some("changed") {
                    if let Some(status) = msg.get("status").cloned() {
                        if let Ok(mut guard) = pending.lock() {
                            guard.latest_status = Some(status);
                        }
                    }
                    notifier.changed(HELPER_TOPIC);
                } else if let Some(id) = msg.get("id").and_then(|v| v.as_u64()) {
                    let result = msg.get("result").cloned().unwrap_or_else(|| json!({}));
                    let waiter = pending
                        .lock()
                        .ok()
                        .and_then(|mut guard| guard.waiters.remove(&id));
                    if let Some(reply) = waiter {
                        reply.send(result);
                    }
                }
            }
            // Helper exited: fail any pending waiters cleanly so calls never hang.
            let drained: Vec<Reply> = pending
                .lock()
                .ok()
                .map(|mut guard| guard.waiters.drain().map(|(_, r)| r).collect())
                .unwrap_or_default();
            for reply in drained {
                reply.send(json!({ "ok": false, "error": "iPhone installer helper exited unexpectedly." }));
            }
        });

        self.boot_error = None;
        self.helper = Some(RunningHelper { child, stdin });
        Ok(())
    }

    fn send_command(&mut self, mut payload: Json, reply: Reply) {
        if let Err(err) = self.ensure_started() {
            if payload.get("op").and_then(|v| v.as_str()) == Some("status") {
                reply.send(unavailable_status(&err));
            } else {
                reply.send(json!({ "ok": false, "error": err }));
            }
            return;
        }
        let id = {
            let mut guard = self.pending.lock().unwrap();
            guard.next_id += 1;
            let id = guard.next_id;
            guard.waiters.insert(id, reply);
            id
        };
        if let Some(obj) = payload.as_object_mut() {
            obj.insert("id".to_owned(), json!(id));
        }
        let write_ok = if let Some(running) = self.helper.as_mut() {
            writeln!(running.stdin, "{payload}").and_then(|_| running.stdin.flush()).is_ok()
        } else {
            false
        };
        if !write_ok {
            self.helper = None;
            let waiter = self.pending.lock().unwrap().waiters.remove(&id);
            if let Some(reply) = waiter {
                if payload.get("op").and_then(|v| v.as_str()) == Some("status") {
                    reply.send(unavailable_status("Lost connection to iPhone installer helper."));
                } else {
                    reply.send(json!({ "ok": false, "error": "Lost connection to iPhone installer helper." }));
                }
            }
        }
    }
}

impl Package for DesktopIosHelper {
    fn new(context: Context) -> Self {
        DesktopIosHelper {
            context,
            helper: None,
            pending: Arc::new(Mutex::new(PendingMap {
                next_id: 0,
                waiters: HashMap::new(),
                latest_status: None,
            })),
            boot_error: None,
        }
    }

    fn later(&mut self, name: &str, args: &Json, _preferred: Option<&Json>, reply: Reply) {
        match name {
            "desktopHelperStatus" => {
                let payload = json!({
                    "op": "status",
                    "slug": args.get("slug").and_then(|v| v.as_str()).unwrap_or(""),
                    "buildNumber": args.get("buildNumber").and_then(|v| v.as_i64()).unwrap_or(0),
                    "metadataUrl": args.get("metadataUrl").and_then(|v| v.as_str()).unwrap_or(""),
                });
                self.send_command(payload, reply);
            }
            "desktopHelperAction" => {
                let payload = json!({
                    "op": args.get("op").and_then(|v| v.as_str()).unwrap_or(""),
                    "slug": args.get("slug").and_then(|v| v.as_str()).unwrap_or(""),
                    "appName": args.get("appName").and_then(|v| v.as_str()).unwrap_or(""),
                    "buildNumber": args.get("buildNumber").and_then(|v| v.as_i64()).unwrap_or(0),
                    "artifactUrl": args.get("artifactUrl").and_then(|v| v.as_str()).unwrap_or(""),
                    "metadataUrl": args.get("metadataUrl").and_then(|v| v.as_str()).unwrap_or(""),
                    "udid": args.get("udid").and_then(|v| v.as_str()).unwrap_or(""),
                    "email": args.get("email").and_then(|v| v.as_str()).unwrap_or(""),
                    "password": args.get("password").and_then(|v| v.as_str()).unwrap_or(""),
                    "code": args.get("code").and_then(|v| v.as_str()).unwrap_or(""),
                });
                self.send_command(payload, reply);
            }
            _ => reply.error("NotSupportedError", None),
        }
    }

    fn destroy(&mut self) {
        if let Some(mut running) = self.helper.take() {
            drop(running.stdin);
            let _ = running.child.kill();
            let _ = running.child.wait();
        }
    }
}
