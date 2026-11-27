//! Running external tools. Programs are looked up on PATH and started directly with fixed
//! argument lists (never through a shell), with a timeout and a cap on captured output.

use std::io::Read;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use crate::environment::which;
use crate::error::{AppError, AppResult};

const MAX_OUTPUT: usize = 32 * 1024 * 1024;

#[derive(Debug)]
pub struct Output {
    pub status: Option<i32>,
    pub stdout: String,
    pub stderr: String,
}

impl Output {
    pub fn ok(&self) -> bool {
        self.status == Some(0)
    }
}

/// Install hint used when a tool is missing.
fn missing(program: &str) -> AppError {
    let pkg = match program {
        "smartctl" => "smartmontools",
        "lspci" => "pciutils",
        "lsusb" => "usbutils",
        "ufw" => "ufw",
        "traceroute" => "traceroute",
        "bluetoothctl" => "bluez",
        "powerprofilesctl" => "power-profiles-daemon",
        "docker" => "docker.io",
        "flatpak" => "flatpak",
        "snap" => "snapd",
        "restic" => "restic",
        "borg" => "borgbackup",
        "timeshift" => "timeshift",
        "nmcli" => "network-manager",
        "ss" | "ip" => "iproute2",
        "zip" | "unzip" => program,
        "7z" => "7zip",
        other => other,
    };
    AppError::Unsupported(format!("`{program}` is not installed. Install it with: sudo apt install {pkg}"))
}

pub fn run(program: &str, args: &[&str], timeout: Duration) -> AppResult<Output> {
    run_env(program, args, &[], timeout)
}

pub fn run_env(program: &str, args: &[&str], env: &[(&str, &str)], timeout: Duration) -> AppResult<Output> {
    run_full(program, args, env, None, None, timeout)
}

/// Run with extra environment, an optional working directory and optional stdin data
/// (used to hand passwords to tools without putting them on the command line).
pub fn run_full(program: &str, args: &[&str], env: &[(&str, &str)], cwd: Option<&std::path::Path>, stdin: Option<&[u8]>, timeout: Duration) -> AppResult<Output> {
    let path = which(program).ok_or_else(|| missing(program))?;
    let mut cmd = Command::new(path);
    cmd.args(args).stdin(if stdin.is_some() { Stdio::piped() } else { Stdio::null() }).stdout(Stdio::piped()).stderr(Stdio::piped()).env("LC_ALL", "C");
    for (k, v) in env {
        cmd.env(k, v);
    }
    if let Some(d) = cwd {
        cmd.current_dir(d);
    }
    let mut child = cmd.spawn()?;
    if let Some(data) = stdin {
        use std::io::Write;
        if let Some(mut si) = child.stdin.take() {
            si.write_all(data)?;
        }
    }
    let mut out = child.stdout.take().unwrap();
    let mut err = child.stderr.take().unwrap();
    // Read both pipes on threads so a chatty stderr can't block the child.
    let t_out = std::thread::spawn(move || {
        let mut v = Vec::new();
        let _ = (&mut out).take(MAX_OUTPUT as u64).read_to_end(&mut v);
        v
    });
    let t_err = std::thread::spawn(move || {
        let mut v = Vec::new();
        let _ = (&mut err).take(1024 * 1024).read_to_end(&mut v);
        v
    });
    let start = Instant::now();
    let status = loop {
        if let Some(s) = child.try_wait()? {
            break s;
        }
        if start.elapsed() > timeout {
            let _ = child.kill();
            let _ = child.wait();
            return Err(AppError::Other(format!("`{program}` did not finish within {} s", timeout.as_secs())));
        }
        std::thread::sleep(Duration::from_millis(15));
    };
    Ok(Output {
        status: status.code(),
        stdout: String::from_utf8_lossy(&t_out.join().unwrap_or_default()).into_owned(),
        stderr: String::from_utf8_lossy(&t_err.join().unwrap_or_default()).into_owned(),
    })
}

/// Run and require exit status 0; the error carries stderr.
pub fn run_ok(program: &str, args: &[&str], timeout: Duration) -> AppResult<String> {
    let o = run(program, args, timeout)?;
    if o.ok() {
        Ok(o.stdout)
    } else {
        let msg = o.stderr.trim();
        Err(AppError::Other(if msg.is_empty() { format!("`{program}` failed") } else { msg.lines().last().unwrap_or(msg).to_string() }))
    }
}

/// Run a privileged action through Polkit (pkexec). The desktop shows its own password prompt.
pub fn privileged(program: &str, args: &[&str], timeout: Duration) -> AppResult<String> {
    let path = which(program).ok_or_else(|| missing(program))?;
    let mut full: Vec<&str> = vec![path.to_str().unwrap_or(program)];
    full.extend_from_slice(args);
    let o = run("pkexec", &full, timeout)?;
    match o.status {
        Some(0) => Ok(o.stdout),
        Some(126) => Err(AppError::Other("Authorization was cancelled.".into())),
        Some(127) => Err(AppError::Other("Not authorized. Polkit refused the request.".into())),
        _ => Err(AppError::Other(o.stderr.trim().lines().last().unwrap_or("the command failed").to_string())),
    }
}

pub const SHORT: Duration = Duration::from_secs(10);
pub const LONG: Duration = Duration::from_secs(120);
pub const VERY_LONG: Duration = Duration::from_secs(1800);

#[cfg(test)]
mod tests {
    #[test]
    fn runs_and_times_out() {
        let o = super::run("echo", &["hi"], super::SHORT).unwrap();
        assert!(o.ok());
        assert_eq!(o.stdout.trim(), "hi");
        assert!(super::run("sleep", &["5"], std::time::Duration::from_millis(200)).is_err());
        assert!(super::run("definitely-not-a-program", &[], super::SHORT).is_err());
    }
}
