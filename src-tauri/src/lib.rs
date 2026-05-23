use std::io::{BufRead, BufReader};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;

use rusqlite::Connection;
use tauri::{
    AppHandle, Emitter, Manager,
    menu::{Menu, MenuItemBuilder, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
};

// ─── 얼굴 감지 이벤트 ───────────────────────────────────────────────────────

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct FaceEvent {
    face_ratio: f64,
    detected: bool,
}

// ─── Swift 서브프로세스 ─────────────────────────────────────────────────────

struct DetectorProcess(Option<Child>);

impl Drop for DetectorProcess {
    fn drop(&mut self) {
        if let Some(ref mut child) = self.0 {
            let _ = child.kill();
        }
    }
}

type SharedDetector = Arc<Mutex<DetectorProcess>>;

// ─── SQLite DB ──────────────────────────────────────────────────────────────

type SharedDb = Arc<Mutex<Connection>>;

fn open_db(app: &AppHandle) -> Connection {
    let data_dir = app.path().app_data_dir().unwrap();
    std::fs::create_dir_all(&data_dir).unwrap();
    let db_path = data_dir.join("stats.db");
    let conn = Connection::open(&db_path).unwrap();
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS alerts (
            id   INTEGER PRIMARY KEY AUTOINCREMENT,
            date TEXT NOT NULL,
            ts   INTEGER NOT NULL
        );",
    )
    .unwrap();
    conn
}

// ─── Commands ───────────────────────────────────────────────────────────────

#[tauri::command]
fn start_detection(app: AppHandle, state: tauri::State<SharedDetector>) {
    let mut guard = state.lock().unwrap();
    if guard.0.is_some() {
        return;
    }

    // dev 모드: 소스 경로 직접 사용 / release: 번들 리소스 사용
    #[cfg(debug_assertions)]
    let swift_script = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("src")
        .join("camera_detector.swift");

    #[cfg(not(debug_assertions))]
    let swift_script = app
        .path()
        .resource_dir()
        .unwrap()
        .join("camera_detector.swift");

    eprintln!("[detection] swift 스크립트 경로: {:?}", swift_script);

    let mut child = match Command::new("swift")
        .arg(&swift_script)
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit()) // 오류 메시지를 터미널에 출력
        .spawn()
    {
        Ok(c) => c,
        Err(e) => {
            eprintln!("[detection] swift 실행 실패: {}", e);
            return;
        }
    };

    let stdout = child.stdout.take().unwrap();
    guard.0 = Some(child);
    drop(guard);

    let app_clone = app.clone();
    let state_arc = Arc::clone(&*state);
    thread::spawn(move || {
        let reader = BufReader::new(stdout);
        for line in reader.lines().flatten() {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&line) {
                let face_ratio = val["faceRatio"].as_f64().unwrap_or(0.0);
                let detected = val["detected"].as_bool().unwrap_or(false);
                let _ = app_clone.emit("face-detection", FaceEvent { face_ratio, detected });
            }
        }
        // Swift 프로세스 종료 → 상태 초기화 후 프론트엔드에 알림
        eprintln!("[detection] swift 프로세스 종료됨");
        state_arc.lock().unwrap().0 = None;
        let _ = app_clone.emit("detection-stopped", ());
    });
}

#[tauri::command]
fn stop_detection(state: tauri::State<SharedDetector>) {
    let mut guard = state.lock().unwrap();
    if let Some(ref mut child) = guard.0 {
        let _ = child.kill();
    }
    guard.0 = None;
}

#[tauri::command]
fn record_alert(db: tauri::State<SharedDb>) {
    let conn = db.lock().unwrap();
    let today = chrono::Local::now().format("%Y-%m-%d").to_string();
    let ts = chrono::Local::now().timestamp();
    let _ = conn.execute(
        "INSERT INTO alerts (date, ts) VALUES (?1, ?2)",
        [&today, &ts.to_string()],
    );
}

#[tauri::command]
fn get_today_count(db: tauri::State<SharedDb>) -> i64 {
    let conn = db.lock().unwrap();
    let today = chrono::Local::now().format("%Y-%m-%d").to_string();
    conn.query_row(
        "SELECT COUNT(*) FROM alerts WHERE date = ?1",
        [&today],
        |row| row.get(0),
    )
    .unwrap_or(0)
}

#[tauri::command]
fn set_overlay_visible(app: AppHandle, visible: bool) {
    let Some(overlay) = app.get_webview_window("overlay") else {
        eprintln!("[overlay] 창을 찾을 수 없음");
        return;
    };
    if visible {
        // 매번 show 할 때 위치 재계산 (숨겨진 상태에서 크기가 0일 수 있음)
        if let Ok(Some(monitor)) = overlay.primary_monitor() {
            let screen_w = monitor.size().width;
            let screen_h = monitor.size().height;
            let overlay_h: u32 = 220;
            let _ = overlay.set_position(tauri::PhysicalPosition {
                x: 0_i32,
                y: (screen_h - overlay_h) as i32,
            });
            let _ = overlay.set_size(tauri::PhysicalSize {
                width: screen_w,
                height: overlay_h,
            });
            eprintln!("[overlay] 위치 설정: {}x{}, y={}", screen_w, overlay_h, screen_h - overlay_h);
        } else {
            eprintln!("[overlay] primary_monitor 실패, 기본 위치 사용");
        }
        let _ = overlay.show();
        let _ = overlay.set_always_on_top(true);
        let _ = overlay.set_ignore_cursor_events(true);
        // 캔버스 재초기화 이벤트 전송
        let _ = overlay.emit("overlay-reset", ());
        eprintln!("[overlay] show 완료");
    } else {
        let _ = overlay.hide();
        eprintln!("[overlay] hide 완료");
    }
}

#[tauri::command]
fn open_settings(app: AppHandle) {
    let Some(win) = app.get_webview_window("settings") else { return };
    let _ = win.show();
    let _ = win.set_focus();
}

#[tauri::command]
fn set_ignore_cursor(app: AppHandle, ignore: bool) {
    let Some(overlay) = app.get_webview_window("overlay") else { return };
    let _ = overlay.set_ignore_cursor_events(ignore);
}

// ─── 오버레이 창 위치 설정 ──────────────────────────────────────────────────

fn position_overlay(app: &AppHandle) {
    let Some(overlay) = app.get_webview_window("overlay") else { return };
    let Ok(Some(monitor)) = overlay.primary_monitor() else { return };

    let screen_w = monitor.size().width;
    let screen_h = monitor.size().height;
    let overlay_h: u32 = 220;

    let _ = overlay.set_position(tauri::PhysicalPosition {
        x: 0_i32,
        y: (screen_h - overlay_h) as i32,
    });
    let _ = overlay.set_size(tauri::PhysicalSize {
        width: screen_w,
        height: overlay_h,
    });
    let _ = overlay.set_ignore_cursor_events(true);
}

// ─── 시스템 트레이 설정 ─────────────────────────────────────────────────────

fn setup_tray(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItemBuilder::with_id("open", "설정 열기").build(app)?;
    let quit = MenuItemBuilder::with_id("quit", "종료").build(app)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let menu = Menu::with_items(app, &[&open, &separator, &quit])?;

    TrayIconBuilder::with_id("main")
        .icon(app.default_window_icon().unwrap().clone())
        .menu(&menu)
        .tooltip("Facing Turtle - 거북목 방지")
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => open_settings(app.clone()),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                open_settings(tray.app_handle().clone());
            }
        })
        .build(app)?;

    Ok(())
}

// ─── 앱 진입점 ──────────────────────────────────────────────────────────────

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let detector: SharedDetector = Arc::new(Mutex::new(DetectorProcess(None)));

    tauri::Builder::default()
        .manage(detector)
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .setup(|app| {
            let db = open_db(app.handle());
            app.manage(Arc::new(Mutex::new(db)) as SharedDb);

            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);

            setup_tray(app.handle())?;
            position_overlay(app.handle());

            if let Some(settings_win) = app.get_webview_window("settings") {
                let win = settings_win.clone();
                settings_win.on_window_event(move |event| {
                    if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                        api.prevent_close();
                        let _ = win.hide();
                    }
                });
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            start_detection,
            stop_detection,
            record_alert,
            get_today_count,
            set_overlay_visible,
            open_settings,
            set_ignore_cursor,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
