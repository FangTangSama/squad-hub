use std::time::Duration;
use tauri::{AppHandle, Url};
use tauri_plugin_updater::UpdaterExt;

// The production app never enables insecure transport. Only the isolated NSIS
// fixture has its own identifier, trust root, and loopback HTTP configuration.
fn endpoint(base: &str, fixture: bool) -> Result<Url, String> {
    let url = Url::parse(base).map_err(|_| "小队地址无效")?;
    let host = url.host_str().unwrap_or_default();
    let valid = if fixture {
        url.scheme() == "http" && host == "127.0.0.1"
    } else {
        url.scheme() == "https" && host.ends_with(".ts.net") && url.port().is_none()
    };
    if !valid || url.origin().ascii_serialization() != base {
        return Err("请使用小队的 Tailscale HTTPS 地址".into());
    }
    url.join("/updates/latest.json").map_err(|_| "更新地址错误".into())
}

#[tauri::command]
pub async fn windows_update(app: AppHandle, base: String, expected: Option<String>) -> Result<Option<String>, String> {
    let url = endpoint(&base, app.config().identifier == "dev.squadhub.updatetest")?;
    let updater = app.updater_builder()
        .endpoints(vec![url.clone()]).map_err(|_| "更新地址不可用")?
        .configure_client(|client| client.no_proxy().redirect(reqwest::redirect::Policy::none()))
        .timeout(Duration::from_secs(if expected.is_some() { 300 } else { 15 }))
        .build().map_err(|_| "更新配置不可用")?;
    let Some(update) = updater.check().await.map_err(|_| "检查更新失败，请稍后重试")? else {
        return Ok(None);
    };
    let version = update.version.clone();
    let path = format!("/updates/{version}/SquadHub-setup.exe");
    if update.download_url != url.join(&path).map_err(|_| "更新地址无效")? {
        return Err("安装包必须来自当前小队服务".into());
    }
    if let Some(wanted) = expected {
        if wanted != version {
            return Err("更新版本已经变化，请重新检查".into());
        }
        update.download_and_install(|_, _| {}, || {}).await
            .map_err(|_| "下载、签名校验或安装失败，请重试")?;
    }
    Ok(Some(version))
}

#[test]
fn restricted_origins() {
    assert!(endpoint("https://mac.squad.ts.net", false).is_ok());
    assert!(endpoint("http://127.0.0.1:17460", true).is_ok());
    for bad in ["http://127.0.0.1:17460", "https://site.invalid", "https://user@mac.squad.ts.net", "http://mac.squad.ts.net", "https://mac.squad.ts.net/path"] {
        assert!(endpoint(bad, false).is_err());
    }
}
