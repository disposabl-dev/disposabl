#[cfg(not(target_os = "ios"))]
use isideload::util::storage::InMemoryStorage;
use isideload::util::storage::SideloadingStorage;
#[cfg(target_os = "ios")]
use rootcause::Report;

pub fn device_storage(service: &'static str, scope: &str) -> Box<dyn SideloadingStorage> {
    #[cfg(target_os = "ios")]
    {
        Box::new(DeviceKeychain {
            service,
            scope: scope.to_owned(),
        })
    }
    #[cfg(not(target_os = "ios"))]
    {
        let _ = (service, scope);
        Box::new(InMemoryStorage::new())
    }
}

#[cfg(target_os = "ios")]
struct DeviceKeychain {
    service: &'static str,
    scope: String,
}

#[cfg(target_os = "ios")]
impl DeviceKeychain {
    fn options(&self, key: &str) -> security_framework::passwords::PasswordOptions {
        use security_framework::passwords::PasswordOptions;
        let mut options =
            PasswordOptions::new_generic_password(self.service, &format!("{}/{key}", self.scope));
        options.set_access_synchronized(Some(false));
        options
    }
}

#[cfg(target_os = "ios")]
impl SideloadingStorage for DeviceKeychain {
    fn store(&self, key: &str, value: &str) -> Result<(), Report> {
        use security_framework::{
            access_control::{ProtectionMode, SecAccessControl},
            passwords::set_generic_password_options,
        };
        // Delete any existing entry first: SecItemUpdate on iOS rejects kSecAttrAccessControl
        // in the query dictionary (-50 errSecParam), whereas a fresh SecItemAdd always succeeds.
        let _ = self.delete(key);
        let mut options = self.options(key);
        let protection = SecAccessControl::create_with_protection(
            Some(ProtectionMode::AccessibleAfterFirstUnlockThisDeviceOnly),
            0,
        )?;
        options.set_access_control(protection);
        set_generic_password_options(value.as_bytes(), options)?;
        Ok(())
    }

    fn retrieve(&self, key: &str) -> Result<Option<String>, Report> {
        use security_framework::passwords::generic_password;
        match generic_password(self.options(key)) {
            Ok(data) => Ok(Some(String::from_utf8(data)?)),
            Err(error) if error.code() == -25300 => Ok(None), // errSecItemNotFound
            Err(error) => Err(error.into()),
        }
    }

    fn delete(&self, key: &str) -> Result<(), Report> {
        use security_framework::passwords::delete_generic_password_options;
        match delete_generic_password_options(self.options(key)) {
            Ok(()) => Ok(()),
            Err(error) if error.code() == -25300 => Ok(()),
            Err(error) => Err(error.into()),
        }
    }
}
