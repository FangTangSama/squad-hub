use std::ptr::{null, null_mut};
use windows_sys::Win32::{
    Foundation::LocalFree,
    Security::Cryptography::{
        CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    },
};

fn protect(mut bytes: Vec<u8>, seal: bool) -> Result<Vec<u8>, String> {
    if bytes.is_empty() || bytes.len() > 16384 {
        return Err("登录数据长度无效".into());
    }
    let mut scope = *b"dev.squadhub.desktop/remembered-login/v1";
    let input = CRYPT_INTEGER_BLOB {
        cbData: bytes.len() as u32,
        pbData: bytes.as_mut_ptr(),
    };
    let domain = CRYPT_INTEGER_BLOB {
        cbData: scope.len() as u32,
        pbData: scope.as_mut_ptr(),
    };
    let mut result = CRYPT_INTEGER_BLOB { cbData: 0, pbData: null_mut() };
    // Both input buffers stay live throughout the synchronous DPAPI call.
    // Use the signed-in Windows account, never machine scope or a second prompt.
    unsafe {
        let ok = if seal {
            CryptProtectData(&input, null(), &domain, null(), null(), CRYPTPROTECT_UI_FORBIDDEN, &mut result)
        } else {
            CryptUnprotectData(&input, null_mut(), &domain, null(), null(), CRYPTPROTECT_UI_FORBIDDEN, &mut result)
        };
        if ok == 0 || result.pbData.is_null() {
            return Err("无法使用当前 Windows 账户保护或恢复本机登录".into());
        }
        let output = std::slice::from_raw_parts(result.pbData, result.cbData as usize).to_vec();
        LocalFree(result.pbData.cast());
        Ok(output)
    }
}

#[tauri::command]
pub fn seal_login(data: String) -> Result<Vec<u8>, String> {
    protect(data.into_bytes(), true)
}

#[tauri::command]
pub fn open_login(data: Vec<u8>) -> Result<String, String> {
    String::from_utf8(protect(data, false)?).map_err(|_| "登录信息已损坏".to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remembers_only_an_intact_record() {
        let sample = "squadhub-test/本地连接".to_string();
        let sealed = seal_login(sample.clone()).unwrap();
        assert_ne!(sample.as_bytes(), &sealed[..]);
        assert_eq!(open_login(sealed.clone()).unwrap(), sample);
        assert!(open_login(sealed[..sealed.len()/2].to_vec()).is_err());
        assert!(open_login(vec![]).is_err());
    }
}
