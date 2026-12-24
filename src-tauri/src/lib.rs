#![cfg_attr(all(not(debug_assertions), target_os = "windows"), windows_subsystem = "windows")]

use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::thread;
use std::time::{Duration, Instant};
use tauri::Emitter;
use tauri::Manager;

#[tauri::command]
async fn show_projector(handle: tauri::AppHandle, show: bool) {
	if show == true {
		let video_window = tauri::WebviewWindowBuilder::new(
			&handle,
			"video_window", /* the unique window label */
			tauri::WebviewUrl::App("Projector.html".into()),
		)
		.build()
		.unwrap();

		video_window.set_always_on_top(true);
		video_window.set_title("projector");
	} else {
		let window = handle.get_webview_window("video_window").unwrap();
		window.close();
	}
}

#[tauri::command]
async fn open_settings(handle: tauri::AppHandle, invoke_message: String) {
	let settings_window = tauri::WebviewWindowBuilder::new(
		&handle,
		"settings_window",
		tauri::WebviewUrl::App("settings.html".into()),
	)
	.transparent(true)
	.theme(Some(tauri::Theme::Dark))
	.resizable(false)
	.decorations(false)
	.build()
	.unwrap();
	settings_window.emit("settings", invoke_message);
}

#[tauri::command]
fn spotify_auth_start(window: tauri::WebviewWindow) -> Result<u16, String> {
	let listener = TcpListener::bind(("127.0.0.1", 0))
		.map_err(|error| format!("Could not start Spotify sign-in callback: {error}"))?;
	let port = listener
		.local_addr()
		.map_err(|error| format!("Could not read Spotify callback address: {error}"))?
		.port();
	listener
		.set_nonblocking(true)
		.map_err(|error| format!("Could not configure Spotify callback: {error}"))?;

	thread::spawn(move || {
		let deadline = Instant::now() + Duration::from_secs(5 * 60);
		loop {
			if Instant::now() >= deadline {
				let _ = window.emit(
					"spotify-oauth-callback",
					format!("http://127.0.0.1:{port}/callback?error=timeout"),
				);
				break;
			}

			match listener.accept() {
				Ok((mut stream, _)) => {
					let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
					let request_line = {
						let mut reader = BufReader::new(&mut stream);
						let mut line = String::new();
						reader.read_line(&mut line).ok();
						line
					};
					let mut request_parts = request_line.split_whitespace();
					let request_method = request_parts.next().unwrap_or("");
					let request_path = request_parts.next().unwrap_or("/");
					let callback_path = request_path.split('?').next().unwrap_or("/");
					if request_method != "GET" || callback_path != "/callback" {
						let _ = stream.write_all(
							b"HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
						);
						continue;
					}

					let body = b"<!doctype html><html><body><p>Spotify responded. You can return to Stagetune.</p></body></html>";
					let header = format!(
						"HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
						body.len()
					);
					let _ = stream.write_all(header.as_bytes());
					let _ = stream.write_all(body);
					let callback_url = format!("http://127.0.0.1:{port}{request_path}");
					let _ = window.emit("spotify-oauth-callback", callback_url);
					break;
				}
				Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
					thread::sleep(Duration::from_millis(100));
				}
				Err(error) => {
					let _ = window.emit(
						"spotify-oauth-callback",
						format!("http://127.0.0.1:{port}/callback?error=callback_failed"),
					);
					eprintln!("Spotify callback listener failed: {error}");
					break;
				}
			}
		}
	});

	Ok(port)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
	let context = tauri::generate_context!();

	tauri::Builder::default()
		.plugin(tauri_plugin_notification::init())
		.plugin(tauri_plugin_dialog::init())
		.plugin(tauri_plugin_shell::init())
		.plugin(tauri_plugin_http::init())
		.plugin(tauri_plugin_os::init())
		.plugin(tauri_plugin_global_shortcut::Builder::new().build())
		.plugin(tauri_plugin_clipboard_manager::init())
		.plugin(tauri_plugin_process::init())
		.plugin(tauri_plugin_fs::init())
		//setup
		.setup(|app| {
			app.on_menu_event(move |app, event| {
				let event_name = event.id();
				app.emit("menu", event_name);
			});
			Ok(())
		})
		.invoke_handler(tauri::generate_handler![show_projector, open_settings, spotify_auth_start])
		.build(context)
		.expect("error while running tauri application")
		.run(|app_handle, event| match event {
			tauri::RunEvent::Ready {} => {
				let window = app_handle.get_webview_window("main").unwrap();
			}
			_ => {}
		});
}
