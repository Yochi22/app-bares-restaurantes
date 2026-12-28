#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::fs::{self, OpenOptions};
use std::hash::{BuildHasher, Hasher};
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::menu::{Menu, MenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};

#[cfg(windows)]
use std::os::windows::process::CommandExt;


struct Server {
    child: Mutex<Option<Child>>,
    port: u16,
    token: String,
    quitting: AtomicBool,
}

fn control_token() -> String {
    let mut seed = std::collections::hash_map::RandomState::new().build_hasher();
    seed.write_u128(Instant::now().elapsed().as_nanos() ^ std::process::id() as u128);
    let a = seed.finish();
    let mut seed2 = std::collections::hash_map::RandomState::new().build_hasher();
    seed2.write_u64(a);
    format!("{:016x}{:016x}", a, seed2.finish())
}

fn request_shutdown(port: u16, token: &str) -> bool {
    let addr: SocketAddr = ([127, 0, 0, 1], port).into();
    let Ok(mut stream) = TcpStream::connect_timeout(&addr, Duration::from_millis(500)) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
    let req = format!(
        "POST /api/control/shutdown HTTP/1.1\r\nHost: 127.0.0.1\r\nx-control-token: {token}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
    );
    if stream.write_all(req.as_bytes()).is_err() {
        return false;
    }
    let mut buf = [0u8; 64];
    matches!(stream.read(&mut buf), Ok(n) if n > 12 && buf[..n].starts_with(b"HTTP/1.1 200"))
}

struct Config {
    port: u16,
    backup_every: u64,
    backup_mirror: Option<String>,
    backup_key: Option<String>,
    fiscal_spool: Option<String>,
    fiscal_cmd: Option<String>,
    origin: Option<String>,
}

fn read_config(dir: &Path) -> Config {
    let path = dir.join("config.json");
    if !path.exists() {
        let sample = serde_json::json!({
            "port": 8080,
            "backupDays": 3,
            "backupMirror": "",
            "backupKey": "",
            "fiscalSpool": "",
            "fiscalCmd": "",
            "origin": ""
        });
        let _ = fs::write(&path, serde_json::to_string_pretty(&sample).unwrap_or_default());
    }
    let v: serde_json::Value = fs::read_to_string(&path)
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default();
    let text = |k: &str| {
        v.get(k)
            .and_then(|x| x.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from)
    };
    Config {
        port: v.get("port").and_then(|p| p.as_u64()).map(|p| p as u16).unwrap_or(8080),
        backup_every: backup_minutes(&v),
        backup_mirror: text("backupMirror"),
        backup_key: text("backupKey"),
        fiscal_spool: text("fiscalSpool"),
        fiscal_cmd: text("fiscalCmd"),
        origin: text("origin"),
    }
}

// "backupDays" manda. Las instalaciones viejas traen "backupEvery": 60 (el
// valor de antes); solo se respeta si alguien lo cambió a mano.
fn backup_minutes(v: &serde_json::Value) -> u64 {
    if let Some(days) = v.get("backupDays").and_then(|d| d.as_f64()) {
        return (days.max(0.0) * 1440.0).round() as u64;
    }
    match v.get("backupEvery").and_then(|m| m.as_u64()) {
        Some(60) | None => 3 * 1440,
        Some(m) => m,
    }
}

fn node_binary() -> PathBuf {
    let name = if cfg!(windows) { "node.exe" } else { "node" };
    std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|d| d.join(name)))
        .filter(|p| p.exists())
        .unwrap_or_else(|| PathBuf::from(name))
}

fn port_open(port: u16) -> bool {
    let addr: SocketAddr = ([127, 0, 0, 1], port).into();
    TcpStream::connect_timeout(&addr, Duration::from_millis(250)).is_ok()
}

fn start_server(app: &AppHandle, cfg: &Config, data: &Path, token: &str) -> Result<Option<Child>, String> {
    if port_open(cfg.port) {
        return Ok(None);
    }
    let res = app.path().resource_dir().map_err(|e| e.to_string())?;
    let entry = res.join("server").join("index.mjs");
    if !entry.exists() {
        return Err(format!("no se encontró {}", entry.display()));
    }
    // Se añade al final: si el servidor se cayó, lo que pasó queda escrito.
    let log_path = data.join("servidor.log");
    if fs::metadata(&log_path).map(|m| m.len() > 2_000_000).unwrap_or(false) {
        let _ = fs::rename(&log_path, data.join("servidor.anterior.log"));
    }
    let log = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&log_path)
        .map_err(|e| e.to_string())?;
    let log_err = log.try_clone().map_err(|e| e.to_string())?;
    let mut cmd = Command::new(node_binary());
    cmd.arg(&entry)
        .arg("--prod")
        .args(["--port", &cfg.port.to_string()])
        .arg("--db")
        .arg(data.join("barralan.sqlite"))
        .arg("--backup-dir")
        .arg(data.join("respaldos"))
        .args(["--backup-every", &cfg.backup_every.to_string()])
        .current_dir(&res)
        .stdout(Stdio::from(log))
        .stderr(Stdio::from(log_err))
        .env("NODE_NO_WARNINGS", "1")
        .env("BARRALAN_PARENT_PID", std::process::id().to_string())
        .env("BARRALAN_CONTROL_TOKEN", token);
    if let Some(m) = &cfg.backup_mirror {
        cmd.args(["--backup-mirror", m]);
    }
    if let Some(s) = &cfg.fiscal_spool {
        cmd.args(["--fiscal-spool", s]);
    }
    if let Some(o) = &cfg.origin {
        cmd.args(["--origin", o]);
    }
    if let Some(k) = &cfg.backup_key {
        cmd.env("BARRALAN_BACKUP_KEY", k);
    }
    if let Some(c) = &cfg.fiscal_cmd {
        cmd.env("BARRALAN_FISCAL_CMD", c);
    }
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000);
    cmd.spawn().map(Some).map_err(|e| format!("no se pudo arrancar Node: {e}"))
}

// Si el servidor se cae, se levanta solo. Si vuelve a caer enseguida se espera
// cada vez un poco más (hasta 30 s) para no castigar la PC.
fn watch_server(app: AppHandle, cfg: Config, data: PathBuf) {
    let mut wait = 1u64;
    let mut started = Instant::now();
    loop {
        std::thread::sleep(Duration::from_secs(1));
        let state = app.state::<Server>();
        if state.quitting.load(Ordering::SeqCst) {
            return;
        }
        let code = {
            let mut child = state.child.lock().unwrap();
            match child.as_mut().map(|c| c.try_wait()) {
                Some(Ok(Some(status))) => {
                    *child = None;
                    status.to_string()
                }
                Some(_) => continue,
                // No es nuestro (ya estaba andando) o no arrancó: solo se actúa si no hay nadie.
                None if port_open(cfg.port) => continue,
                None => "sin proceso".into(),
            }
        };
        if started.elapsed() > Duration::from_secs(60) {
            wait = 1;
        }
        std::thread::sleep(Duration::from_secs(wait));
        wait = (wait * 2).min(30);
        // `quitting` se mira con el candado puesto: al apagar no se revive.
        let mut child = state.child.lock().unwrap();
        if state.quitting.load(Ordering::SeqCst) {
            return;
        }
        if let Ok(mut log) = OpenOptions::new().create(true).append(true).open(data.join("servidor.log")) {
            let _ = writeln!(log, "── el servidor se detuvo ({code}): se levanta de nuevo ──");
        }
        started = Instant::now();
        if let Ok(new) = start_server(&app, &cfg, &data, &state.token) {
            *child = new;
        }
    }
}

fn stop_server(app: &AppHandle) {
    let Some(state) = app.try_state::<Server>() else { return };
    state.quitting.store(true, Ordering::SeqCst);
    let Some(mut child) = state.child.lock().unwrap().take() else { return };
    if request_shutdown(state.port, &state.token) {
        let deadline = Instant::now() + Duration::from_secs(15);
        while Instant::now() < deadline {
            if let Ok(Some(_)) = child.try_wait() {
                return;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    }
    let _ = child.kill();
    let _ = child.wait();
}

fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, None))
        .setup(|app| {
            let handle = app.handle().clone();
            let data = handle.path().app_data_dir()?;
            fs::create_dir_all(&data)?;
            let cfg = read_config(&data);

            let autostart = handle.autolaunch();
            if !data.join(".autostart").exists() {
                let _ = autostart.enable();
                let _ = fs::write(data.join(".autostart"), "1");
            }

            let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("BarraLAN · Caja")
                .inner_size(1280.0, 820.0)
                .min_inner_size(1024.0, 700.0)
                .center()
                .build()?;

            let token = control_token();
            let child = match start_server(&handle, &cfg, &data, &token) {
                Ok(c) => c,
                Err(e) => {
                    let msg = serde_json::to_string(&e).unwrap_or_default();
                    let _ = window.eval(&format!(
                        "document.getElementById('err').style.display='block';document.getElementById('err').textContent={msg};"
                    ));
                    None
                }
            };
            app.manage(Server { child: Mutex::new(child), port: cfg.port, token, quitting: AtomicBool::new(false) });

            let port = cfg.port;
            {
                let (app, data) = (handle.clone(), data.clone());
                std::thread::spawn(move || watch_server(app, cfg, data));
            }
            let w = window.clone();
            std::thread::spawn(move || {
                let deadline = Instant::now() + Duration::from_secs(40);
                let mut warned = false;
                loop {
                    if port_open(port) {
                        if let Ok(url) = format!("http://127.0.0.1:{port}/caja").parse() {
                            let _ = w.navigate(url);
                        }
                        return;
                    }
                    if !warned && Instant::now() > deadline {
                        warned = true;
                        let _ = w.eval(
                            "document.getElementById('err').style.display='block';document.getElementById('err').textContent='El servidor no responde. Seguimos intentando; el detalle está en servidor.log, en la carpeta de datos.';",
                        );
                    }
                    std::thread::sleep(Duration::from_millis(200));
                }
            });

            let open = MenuItem::with_id(app, "open", "Abrir caja", true, None::<&str>)?;
            let folder = MenuItem::with_id(app, "folder", "Carpeta de datos", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Apagar servidor y salir", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open, &folder, &quit])?;
            let data_dir = data.clone();
            TrayIconBuilder::with_id("main")
                .icon(app.default_window_icon().cloned().ok_or("sin icono")?)
                .tooltip("BarraLAN · servidor del local")
                .menu(&menu)
                .on_menu_event(move |app, ev| match ev.id().as_ref() {
                    "open" => show_main(app),
                    "folder" => {
                        let opener = if cfg!(windows) { "explorer" } else { "xdg-open" };
                        let _ = Command::new(opener).arg(&data_dir).spawn();
                    }
                    "quit" => {
                        stop_server(app);
                        app.exit(0);
                    }
                    _ => {}
                })
                .build(app)?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .build(tauri::generate_context!())
        .expect("no se pudo iniciar BarraLAN")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                stop_server(app);
            }
        });
}
