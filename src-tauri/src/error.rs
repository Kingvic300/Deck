use serde::{Serialize, Serializer};

/// Error type returned by every Tauri command. Serialized as `{ kind, message }` so the
/// frontend can tell a permission problem from an unsupported feature.
#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("{0}")]
    Io(#[from] std::io::Error),
    #[error("database error: {0}")]
    Database(#[from] rusqlite::Error),
    #[error("{0}")]
    Json(#[from] serde_json::Error),
    #[error("invalid input: {0}")]
    InvalidInput(String),
    // Used by modules that detect missing hardware or tools.
    #[allow(dead_code)]
    #[error("not supported on this system: {0}")]
    Unsupported(String),
    #[allow(dead_code)]
    #[error("{0}")]
    Other(String),
}

impl AppError {
    fn kind(&self) -> &'static str {
        match self {
            AppError::Io(e) if e.kind() == std::io::ErrorKind::PermissionDenied => "permission",
            AppError::Io(e) if e.kind() == std::io::ErrorKind::NotFound => "not_found",
            AppError::Io(_) => "io",
            AppError::Database(_) => "database",
            AppError::Json(_) => "json",
            AppError::InvalidInput(_) => "invalid_input",
            AppError::Unsupported(_) => "unsupported",
            AppError::Other(_) => "other",
        }
    }
}

impl Serialize for AppError {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeStruct;
        let mut st = s.serialize_struct("AppError", 2)?;
        st.serialize_field("kind", self.kind())?;
        st.serialize_field("message", &self.to_string())?;
        st.end()
    }
}

pub type AppResult<T> = Result<T, AppError>;
