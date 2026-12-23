//! A small app that keeps the owner key off the web page. The page asks, this app
//! shows what would be signed, and only the owner's click signs it.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod client;
mod signing;

use client::{Pairing, Sent};
use keyring::Entry;
use serde::Serialize;
use signing::Key;
use std::{fs, path::PathBuf};
use tauri::{AppHandle, Manager, State, async_runtime::Mutex};

type Result<T> = std::result::Result<T, String>;

fn say(error: impl ToString) -> String {
    error.to_string()
}

/// The system's own store: Keychain on macOS, Credential Manager on Windows.
fn entry() -> Result<Entry> {
    Entry::new("quantum-safe-treasury", "owner").map_err(say)
}
fn key() -> Result<Option<Key>> {
    match entry()?.get_password() {
        Ok(code) => Key::from_code(&code).map(Some),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(error) => Err(say(error)),
    }
}
fn need_key() -> Result<Key> {
    key()?.ok_or("There is no key in this app yet.".into())
}
/// Never replaces a key: that could lock the owner out of a treasury.
fn keep(key: &Key) -> Result<()> {
    if self::key()?.is_some() {
        return Err("This app already has a key.".into());
    }
    entry()?.set_password(&key.code).map_err(say)
}

fn file(app: &AppHandle) -> Result<PathBuf> {
    Ok(app.path().app_config_dir().map_err(say)?.join("treasury.json"))
}
fn pairing(app: &AppHandle) -> Result<Option<Pairing>> {
    match fs::read(file(app)?) {
        Ok(saved) => serde_json::from_slice(&saved).map(Some).map_err(say),
        Err(_) => Ok(None),
    }
}
fn need_pairing(app: &AppHandle) -> Result<Pairing> {
    pairing(app)?.ok_or("Connect to a treasury first.".into())
}

#[derive(Serialize)]
struct View {
    has_key: bool,
    server: Option<String>,
    treasury: Option<String>,
}
#[derive(Serialize)]
struct Asked {
    call: String,
    /// What it does, or why this app won't sign it.
    text: std::result::Result<String, String>,
    /// The text leaves out a part of an address, and the owner has to fill it in.
    is_covered: bool,
}

#[tauri::command]
fn view(app: AppHandle) -> Result<View> {
    let (server, treasury) = pairing(&app)?.map(|p| (p.server, p.treasury)).unzip();
    Ok(View { has_key: key()?.is_some(), server, treasury })
}

#[tauri::command]
fn create_key() -> Result<String> {
    let key = Key::random()?;
    keep(&key)?;
    Ok(key.code)
}

#[tauri::command]
fn use_code(code: String) -> Result<()> {
    keep(&Key::from_code(&code)?)
}

#[tauri::command]
fn recovery_code() -> Result<String> {
    Ok(need_key()?.code)
}

#[tauri::command]
async fn connect(app: AppHandle, server: String, name: String, password: String) -> Result<()> {
    let pairing = client::connect(&server, &need_key()?, &name, &password).await?;
    let file = file(&app)?;
    fs::create_dir_all(file.parent().expect("inside a folder")).map_err(say)?;
    fs::write(file, serde_json::to_vec(&pairing).map_err(say)?).map_err(say)
}

#[tauri::command]
fn disconnect(app: AppHandle) -> Result<()> {
    fs::remove_file(file(&app)?).map_err(say)
}

#[tauri::command]
async fn request(app: AppHandle) -> Result<Option<Asked>> {
    let pairing = need_pairing(&app)?;
    let Some(call) = pairing.request(&need_key()?).await? else { return Ok(None) };
    let to = signing::parse(&call).ok().and_then(|c| signing::receiver(&c));
    let text = pairing.read(&call).map(|text| to.iter().fold(text, |text, to| signing::covered(&text, &call, to)));
    Ok(Some(Asked { text, is_covered: to.is_some(), call }))
}

#[tauri::command]
async fn approve(app: AppHandle, sent: State<'_, Mutex<Option<Sent>>>, call: String, missing: String) -> Result<String> {
    if signing::receiver(&signing::parse(&call)?).is_some_and(|to| !signing::fills(&call, &to, &missing)) {
        return Err("Nothing was signed. This request has another address there. If you took yours from your own \
                    wallet, something changed the address on the way: reject this, and don't use that web page again."
            .into());
    }
    need_pairing(&app)?.approve(&need_key()?, &call, &mut *sent.lock().await).await
}

#[tauri::command]
async fn reject(app: AppHandle, call: String) -> Result<()> {
    need_pairing(&app)?.reject(&need_key()?, &call).await
}

#[tauri::command]
async fn freeze(app: AppHandle) -> Result<String> {
    need_pairing(&app)?.freeze(&need_key()?).await
}

fn main() {
    tauri::Builder::default()
        .manage(Mutex::new(None::<Sent>))
        .invoke_handler(tauri::generate_handler![
            view, create_key, use_code, recovery_code, connect, disconnect, request, approve, reject, freeze
        ])
        .run(tauri::generate_context!())
        .expect("the app window could not open");
}
