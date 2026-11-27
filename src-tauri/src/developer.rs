//! Developer toolkit: toolchains, virtual environments, environment variables and PATH,
//! local servers, Git repositories, SSH keys and hosts, Docker and database services.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;

use crate::error::{AppError, AppResult};
use crate::exec;

fn home() -> PathBuf {
    PathBuf::from(std::env::var("HOME").unwrap_or_else(|_| "/".into()))
}

// ---------------------------------------------------------------------------------------------
// Toolchains

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Toolchain {
    pub name: String,
    pub group: &'static str,
    pub path: Option<String>,
    pub version: Option<String>,
    pub package: &'static str,
}

const TOOLS: &[(&str, &str, &[&str], &str)] = &[
    ("node", "JavaScript", &["--version"], "nodejs"),
    ("npm", "JavaScript", &["--version"], "npm"),
    ("pnpm", "JavaScript", &["--version"], "pnpm (npm i -g pnpm)"),
    ("yarn", "JavaScript", &["--version"], "yarnpkg"),
    ("bun", "JavaScript", &["--version"], "bun (bun.sh)"),
    ("deno", "JavaScript", &["--version"], "deno (deno.land)"),
    ("python3", "Python", &["--version"], "python3"),
    ("pip3", "Python", &["--version"], "python3-pip"),
    ("pipx", "Python", &["--version"], "pipx"),
    ("uv", "Python", &["--version"], "uv (astral.sh)"),
    ("poetry", "Python", &["--version"], "python3-poetry"),
    ("java", "Java", &["-version"], "default-jdk"),
    ("javac", "Java", &["-version"], "default-jdk"),
    ("mvn", "Java", &["--version"], "maven"),
    ("gradle", "Java", &["--version"], "gradle"),
    ("rustc", "Rust", &["--version"], "rustup (rustup.rs)"),
    ("cargo", "Rust", &["--version"], "rustup (rustup.rs)"),
    ("rustup", "Rust", &["--version"], "rustup (rustup.rs)"),
    ("go", "Go", &["version"], "golang"),
    ("gcc", "C/C++", &["--version"], "build-essential"),
    ("g++", "C/C++", &["--version"], "build-essential"),
    ("clang", "C/C++", &["--version"], "clang"),
    ("make", "C/C++", &["--version"], "make"),
    ("cmake", "C/C++", &["--version"], "cmake"),
    ("dotnet", ".NET", &["--version"], "dotnet-sdk (Microsoft repo)"),
    ("php", "PHP", &["--version"], "php-cli"),
    ("composer", "PHP", &["--version"], "composer"),
    ("ruby", "Ruby", &["--version"], "ruby"),
    ("dart", "Dart/Flutter", &["--version"], "dart (dart.dev)"),
    ("flutter", "Dart/Flutter", &["--version", "--suppress-analytics"], "flutter (flutter.dev)"),
    ("git", "Tools", &["--version"], "git"),
    ("gh", "Tools", &["--version"], "gh"),
    ("docker", "Tools", &["--version"], "docker.io"),
    ("kubectl", "Tools", &["version", "--client"], "kubectl"),
    ("terraform", "Tools", &["version"], "terraform"),
    ("code", "Tools", &["--version"], "code (VS Code)"),
];

pub fn toolchains() -> Vec<Toolchain> {
    // Version commands are slow (java, dotnet, flutter); run them in parallel.
    let handles: Vec<_> = TOOLS
        .iter()
        .map(|(name, group, args, pkg)| {
            let (name, group, args, pkg) = (*name, *group, *args, *pkg);
            std::thread::spawn(move || {
                let path = crate::environment::which(name).map(|p| p.to_string_lossy().into_owned());
                let version = path.as_ref().and_then(|_| {
                    let o = exec::run(name, args, Duration::from_secs(15)).ok()?;
                    let text = if o.stdout.trim().is_empty() { o.stderr } else { o.stdout };
                    text.lines().map(str::trim).find(|l| !l.is_empty()).map(|l| l.chars().take(120).collect())
                });
                Toolchain { name: name.into(), group, path, version, package: pkg }
            })
        })
        .collect();
    handles.into_iter().filter_map(|h| h.join().ok()).collect()
}

/// Folders skipped when scanning your home for projects.
fn skip(name: &str) -> bool {
    matches!(name, "node_modules" | ".cache" | ".local" | ".npm" | ".cargo" | ".rustup" | "target" | ".git" | "snap" | ".var" | ".mozilla" | ".config" | "go" | ".gradle" | ".m2" | ".pnpm-store" | "vendor" | "dist" | "build" | ".venv" | "venv" | "__pycache__" | ".nuget" | ".dotnet" | ".pub-cache" | "Android" | ".android")
}

/// Breadth-first scan of the home folder (depth-limited) calling `f` on each directory.
fn scan_home(max_depth: usize, mut f: impl FnMut(&Path) -> bool) {
    let mut queue = std::collections::VecDeque::from([(home(), 0usize)]);
    let mut visited = 0;
    while let Some((dir, depth)) = queue.pop_front() {
        visited += 1;
        if visited > 40_000 {
            break;
        }
        // `f` returns true when the folder is a match and should not be descended into.
        if depth > 0 && f(&dir) {
            continue;
        }
        if depth >= max_depth {
            continue;
        }
        let Ok(rd) = fs::read_dir(&dir) else { continue };
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            if e.file_type().map(|t| t.is_dir()).unwrap_or(false) && !skip(&name) && !(depth == 0 && name.starts_with('.') && name != ".ssh") {
                queue.push_back((e.path(), depth + 1));
            }
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Venv {
    pub path: String,
    pub python: Option<String>,
}

pub fn venvs() -> Vec<Venv> {
    let mut out = Vec::new();
    let mut check = |dir: &Path| {
        for name in [".venv", "venv", "env"] {
            let cfg = dir.join(name).join("pyvenv.cfg");
            if let Ok(t) = fs::read_to_string(&cfg) {
                let ver = t.lines().find_map(|l| l.strip_prefix("version").or_else(|| l.strip_prefix("version_info"))).map(|v| v.trim_start_matches([' ', '=']).trim().to_string());
                out.push(Venv { path: dir.join(name).to_string_lossy().into_owned(), python: ver });
            }
        }
        false
    };
    scan_home(4, &mut check);
    out
}

// ---------------------------------------------------------------------------------------------
// Environment variables and PATH

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PathEntry {
    pub dir: String,
    pub exists: bool,
    pub duplicate: bool,
    pub programs: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnvInfo {
    pub variables: Vec<(String, String)>,
    pub path: Vec<PathEntry>,
    /// Variables Deck manages in ~/.config/environment.d/60-deck.conf.
    pub managed: Vec<(String, String)>,
    pub managed_file: String,
}

fn managed_file() -> PathBuf {
    home().join(".config/environment.d/60-deck.conf")
}

fn read_managed() -> Vec<(String, String)> {
    fs::read_to_string(managed_file()).unwrap_or_default().lines().filter(|l| !l.starts_with('#')).filter_map(|l| l.split_once('=')).map(|(k, v)| (k.trim().to_string(), v.trim().to_string())).collect()
}

pub fn env_info() -> EnvInfo {
    let secret = |k: &str| ["TOKEN", "SECRET", "PASSWORD", "PASSWD", "API_KEY", "PRIVATE"].iter().any(|s| k.to_uppercase().contains(s));
    let mut variables: Vec<(String, String)> = std::env::vars().map(|(k, v)| {
        let shown = if secret(&k) { "•••• (hidden)".to_string() } else { v };
        (k, shown)
    }).collect();
    variables.sort();
    let mut seen = std::collections::HashSet::new();
    let path = std::env::var("PATH")
        .unwrap_or_default()
        .split(':')
        .map(|d| PathEntry { dir: d.into(), exists: Path::new(d).is_dir(), duplicate: !seen.insert(d.to_string()), programs: fs::read_dir(d).map(|r| r.count()).unwrap_or(0) })
        .collect();
    EnvInfo { variables, path, managed: read_managed(), managed_file: managed_file().to_string_lossy().into_owned() }
}

/// Set (or with `value: None` remove) a variable in environment.d. Applies at next login.
pub fn set_env(key: &str, value: Option<&str>) -> AppResult<()> {
    if key.is_empty() || key.len() > 100 || !key.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') || key.starts_with(|c: char| c.is_ascii_digit()) {
        return Err(AppError::InvalidInput("variable names use letters, digits and _".into()));
    }
    if value.is_some_and(|v| v.contains('\n') || v.len() > 4000) {
        return Err(AppError::InvalidInput("value must be one line".into()));
    }
    let mut vars: Vec<(String, String)> = read_managed().into_iter().filter(|(k, _)| k != key).collect();
    if let Some(v) = value {
        vars.push((key.to_string(), v.to_string()));
    }
    let f = managed_file();
    fs::create_dir_all(f.parent().unwrap())?;
    let body = std::iter::once("# Managed by Deck. Applied by systemd at login (environment.d).".to_string()).chain(vars.iter().map(|(k, v)| format!("{k}={v}"))).collect::<Vec<_>>().join("\n");
    fs::write(&f, body + "\n")?;
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// Local servers

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalServer {
    pub port: u16,
    pub address: String,
    pub protocol: &'static str,
    pub pid: Option<u32>,
    pub process: Option<String>,
    pub command: Option<String>,
    pub cwd: Option<String>,
    pub url: Option<String>,
}

pub fn local_servers() -> Vec<LocalServer> {
    let mut out: Vec<LocalServer> = Vec::new();
    for s in crate::sockets::all().into_iter().filter(|s| s.state == "LISTEN" && s.protocol.starts_with("tcp")) {
        if out.iter().any(|o| o.port == s.local_port && o.pid == s.pid) {
            continue; // same server on IPv4 and IPv6
        }
        let (command, cwd) = s.pid.map(|p| {
            let cmd = fs::read(format!("/proc/{p}/cmdline")).ok().map(|b| b.split(|c| *c == 0).filter(|x| !x.is_empty()).map(|x| String::from_utf8_lossy(x).into_owned()).collect::<Vec<_>>().join(" "));
            let cwd = fs::read_link(format!("/proc/{p}/cwd")).ok().map(|c| c.to_string_lossy().into_owned());
            (cmd, cwd)
        }).unwrap_or((None, None));
        // Ports below 1024 are system services; above, likely something you started.
        let http_like = s.local_port >= 1024 && s.pid.is_some();
        out.push(LocalServer { port: s.local_port, address: s.local_address.clone(), protocol: s.protocol, url: http_like.then(|| format!("http://localhost:{}", s.local_port)), pid: s.pid, process: s.process.clone(), command, cwd });
    }
    out.sort_by_key(|s| s.port);
    out
}

// ---------------------------------------------------------------------------------------------
// Git

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Repo {
    pub path: String,
    pub name: String,
    pub branch: Option<String>,
    pub changes: usize,
    pub ahead: u32,
    pub behind: u32,
    pub last_commit: Option<String>,
    pub last_commit_at: Option<i64>,
    pub remote: Option<String>,
    /// Build output folders that can be regenerated (node_modules, target, …) and their size.
    pub artifacts: Vec<(String, u64)>,
}

fn git(repo: &Path, args: &[&str]) -> Option<String> {
    let mut a = vec!["-C", repo.to_str()?];
    a.extend_from_slice(args);
    exec::run("git", &a, Duration::from_secs(10)).ok().filter(|o| o.ok()).map(|o| o.stdout)
}

fn dir_size(p: &Path) -> u64 {
    let mut total = 0;
    let mut stack = vec![p.to_path_buf()];
    while let Some(d) = stack.pop() {
        let Ok(rd) = fs::read_dir(&d) else { continue };
        for e in rd.flatten() {
            let Ok(m) = e.metadata() else { continue };
            if m.is_dir() {
                stack.push(e.path());
            } else {
                total += m.len();
            }
        }
    }
    total
}

pub fn repo_info(p: &Path, with_sizes: bool) -> Repo {
    let status = git(p, &["status", "--porcelain=v2", "--branch"]).unwrap_or_default();
    let head = |k: &str| status.lines().find_map(|l| l.strip_prefix(k)).map(|s| s.trim().to_string());
    let (ahead, behind) = head("# branch.ab ").map(|ab| {
        let mut it = ab.split_whitespace().map(|x| x.trim_start_matches(['+', '-']).parse().unwrap_or(0));
        (it.next().unwrap_or(0), it.next().unwrap_or(0))
    }).unwrap_or((0, 0));
    let log = git(p, &["log", "-1", "--format=%s%x00%ct"]).unwrap_or_default();
    let (subject, at) = log.trim().split_once('\0').map(|(s, t)| (Some(s.to_string()), t.parse::<i64>().ok().map(|x| x * 1000))).unwrap_or((None, None));
    let artifacts = if with_sizes {
        ["node_modules", "target", ".venv", "venv", "build", "dist", ".next", ".gradle", "__pycache__"].iter().map(|n| p.join(n)).filter(|d| d.is_dir()).map(|d| (d.file_name().unwrap().to_string_lossy().into_owned(), dir_size(&d))).collect()
    } else {
        Vec::new()
    };
    Repo {
        name: p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
        path: p.to_string_lossy().into_owned(),
        branch: head("# branch.head "),
        changes: status.lines().filter(|l| !l.starts_with('#')).count(),
        ahead,
        behind,
        last_commit: subject,
        last_commit_at: at,
        remote: git(p, &["remote", "get-url", "origin"]).map(|s| s.trim().to_string()),
        artifacts,
    }
}

pub fn repos(with_sizes: bool) -> Vec<Repo> {
    let mut found = Vec::new();
    scan_home(5, |d| {
        if d.join(".git").exists() {
            found.push(d.to_path_buf());
            true
        } else {
            false
        }
    });
    let handles: Vec<_> = found.into_iter().map(|p| std::thread::spawn(move || repo_info(&p, with_sizes))).collect();
    let mut out: Vec<Repo> = handles.into_iter().filter_map(|h| h.join().ok()).collect();
    out.sort_by(|a, b| b.last_commit_at.cmp(&a.last_commit_at));
    out
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoDetails {
    pub status: String,
    pub log: Vec<(String, String, String, i64)>,
    pub branches: Vec<String>,
    pub remotes: String,
}

pub fn repo_details(path: &str) -> AppResult<RepoDetails> {
    let p = crate::filesystem::checked(path)?;
    if !p.join(".git").exists() {
        return Err(AppError::InvalidInput("not a Git repository".into()));
    }
    let log = git(&p, &["log", "-40", "--format=%h%x00%an%x00%s%x00%ct"]).unwrap_or_default();
    Ok(RepoDetails {
        status: git(&p, &["status", "--short", "--branch"]).unwrap_or_default(),
        log: log.lines().filter_map(|l| {
            let f: Vec<&str> = l.split('\0').collect();
            Some((f.first()?.to_string(), f.get(1)?.to_string(), f.get(2)?.to_string(), f.get(3)?.parse::<i64>().ok()? * 1000))
        }).collect(),
        branches: git(&p, &["branch", "--format=%(refname:short)"]).unwrap_or_default().lines().map(String::from).collect(),
        remotes: git(&p, &["remote", "-v"]).unwrap_or_default(),
    })
}

pub fn git_config() -> Vec<(String, String)> {
    exec::run_ok("git", &["config", "--global", "--list"], exec::SHORT).unwrap_or_default().lines().filter_map(|l| l.split_once('=')).map(|(k, v)| (k.into(), v.into())).collect()
}

pub fn gh_status() -> Option<String> {
    crate::environment::which("gh")?;
    let o = exec::run("gh", &["auth", "status"], exec::SHORT).ok()?;
    // gh prints to stderr; strip the token line just in case.
    Some(format!("{}{}", o.stdout, o.stderr).lines().filter(|l| !l.to_lowercase().contains("token:")).collect::<Vec<_>>().join("\n"))
}

// ---------------------------------------------------------------------------------------------
// SSH

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SshKey {
    pub path: String,
    pub kind: String,
    pub bits: Option<u32>,
    pub fingerprint: String,
    pub comment: String,
    pub public_key: String,
    pub has_private: bool,
}

pub fn ssh_keys() -> Vec<SshKey> {
    let dir = home().join(".ssh");
    crate::sysfs::list_dir(&dir)
        .into_iter()
        .filter(|p| p.extension().is_some_and(|e| e == "pub"))
        .filter_map(|p| {
            let public_key = fs::read_to_string(&p).ok()?.trim().to_string();
            let fp = exec::run_ok("ssh-keygen", &["-lf", p.to_str()?], exec::SHORT).ok()?;
            // "256 SHA256:abc comment (ED25519)"
            let mut it = fp.split_whitespace();
            let bits = it.next()?.parse().ok();
            let fingerprint = it.next()?.to_string();
            let rest: Vec<&str> = it.collect();
            let kind = rest.last().map(|k| k.trim_matches(['(', ')']).to_string()).unwrap_or_default();
            let comment = rest[..rest.len().saturating_sub(1)].join(" ");
            Some(SshKey { has_private: p.with_extension("").exists(), path: p.to_string_lossy().into_owned(), kind, bits, fingerprint, comment, public_key })
        })
        .collect()
}

pub fn ssh_generate(name: &str, comment: &str, passphrase: &str) -> AppResult<String> {
    if name.is_empty() || !name.chars().all(|c| c.is_ascii_alphanumeric() || "_-.".contains(c)) || name.starts_with('.') {
        return Err(AppError::InvalidInput("file name: letters, digits, _ - .".into()));
    }
    if comment.contains('\n') || comment.len() > 200 {
        return Err(AppError::InvalidInput("comment must be one line".into()));
    }
    let dir = home().join(".ssh");
    fs::create_dir_all(&dir)?;
    std::fs::set_permissions(&dir, std::os::unix::fs::PermissionsExt::from_mode(0o700))?;
    let path = dir.join(name);
    if path.exists() {
        return Err(AppError::InvalidInput(format!("{} already exists", path.display())));
    }
    exec::run_ok("ssh-keygen", &["-q", "-t", "ed25519", "-f", path.to_str().unwrap(), "-C", comment, "-N", passphrase], exec::LONG)?;
    Ok(format!("{}.pub", path.display()))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SshHost {
    pub alias: String,
    pub host_name: Option<String>,
    pub user: Option<String>,
    pub port: Option<String>,
    pub identity: Option<String>,
}

pub fn ssh_hosts() -> Vec<SshHost> {
    let text = fs::read_to_string(home().join(".ssh/config")).unwrap_or_default();
    let mut out: Vec<SshHost> = Vec::new();
    for l in text.lines().map(str::trim).filter(|l| !l.starts_with('#') && !l.is_empty()) {
        let Some((k, v)) = l.split_once(char::is_whitespace) else { continue };
        let v = v.trim().trim_start_matches('=').trim().to_string();
        match k.to_lowercase().as_str() {
            "host" => out.extend(v.split_whitespace().filter(|a| !a.contains('*')).map(|a| SshHost { alias: a.into(), host_name: None, user: None, port: None, identity: None })),
            "hostname" => { if let Some(h) = out.last_mut() { h.host_name = Some(v) } }
            "user" => { if let Some(h) = out.last_mut() { h.user = Some(v) } }
            "port" => { if let Some(h) = out.last_mut() { h.port = Some(v) } }
            "identityfile" => { if let Some(h) = out.last_mut() { h.identity = Some(v) } }
            _ => {}
        }
    }
    out
}

// ---------------------------------------------------------------------------------------------
// Docker

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Docker {
    pub available: bool,
    pub error: Option<String>,
    pub containers: Vec<Value>,
    pub images: Vec<Value>,
    pub volumes: Vec<Value>,
    pub networks: Vec<Value>,
    pub stats: Vec<Value>,
    pub compose: Vec<Value>,
    pub disk: Vec<Value>,
}

fn docker_json(args: &[&str]) -> Result<Vec<Value>, String> {
    let o = exec::run("docker", args, Duration::from_secs(20)).map_err(|e| e.to_string())?;
    if !o.ok() {
        return Err(o.stderr.trim().to_string());
    }
    let t = o.stdout.trim();
    // `docker compose ls` prints a JSON array, the others one object per line.
    if t.starts_with('[') {
        return Ok(serde_json::from_str::<Vec<Value>>(t).unwrap_or_default());
    }
    Ok(t.lines().filter_map(|l| serde_json::from_str(l).ok()).collect())
}

pub fn docker() -> Docker {
    if crate::environment::which("docker").is_none() {
        return Docker { available: false, error: Some("Docker is not installed. Install it with: sudo apt install docker.io".into()), containers: vec![], images: vec![], volumes: vec![], networks: vec![], stats: vec![], compose: vec![], disk: vec![] };
    }
    let containers = match docker_json(&["ps", "-a", "--format", "{{json .}}"]) {
        Ok(c) => c,
        Err(e) => {
            let hint = if e.contains("permission denied") { " Add yourself to the docker group: sudo usermod -aG docker $USER, then log in again." } else { "" };
            return Docker { available: false, error: Some(format!("{e}{hint}")), containers: vec![], images: vec![], volumes: vec![], networks: vec![], stats: vec![], compose: vec![], disk: vec![] };
        }
    };
    let running = containers.iter().any(|c| c["State"] == "running");
    Docker {
        available: true,
        error: None,
        images: docker_json(&["images", "--format", "{{json .}}"]).unwrap_or_default(),
        volumes: docker_json(&["volume", "ls", "--format", "{{json .}}"]).unwrap_or_default(),
        networks: docker_json(&["network", "ls", "--format", "{{json .}}"]).unwrap_or_default(),
        stats: if running { docker_json(&["stats", "--no-stream", "--format", "{{json .}}"]).unwrap_or_default() } else { vec![] },
        compose: docker_json(&["compose", "ls", "-a", "--format", "json"]).unwrap_or_default(),
        disk: docker_json(&["system", "df", "--format", "{{json .}}"]).unwrap_or_default(),
        containers,
    }
}

fn checked_docker_id(s: &str) -> AppResult<&str> {
    if !s.is_empty() && s.len() < 200 && !s.starts_with('-') && s.chars().all(|c| c.is_ascii_alphanumeric() || "_.-:/@".contains(c)) {
        Ok(s)
    } else {
        Err(AppError::InvalidInput("invalid Docker name or id".into()))
    }
}

pub fn docker_action(kind: &str, action: &str, id: &str) -> AppResult<String> {
    let id = checked_docker_id(id)?;
    let args: Vec<&str> = match (kind, action) {
        ("container", "start" | "stop" | "restart" | "pause" | "unpause") => vec![action, id],
        ("container", "remove") => vec!["rm", id],
        ("image", "remove") => vec!["rmi", id],
        ("volume", "remove") => vec!["volume", "rm", id],
        ("network", "remove") => vec!["network", "rm", id],
        ("compose", "up") => vec!["compose", "-p", id, "start"],
        ("compose", "down") => vec!["compose", "-p", id, "stop"],
        ("system", "prune") => vec!["system", "prune", "-f"],
        _ => return Err(AppError::InvalidInput("unknown Docker action".into())),
    };
    exec::run_ok("docker", &args, exec::LONG)
}

pub fn docker_logs(id: &str) -> AppResult<String> {
    let id = checked_docker_id(id)?;
    let o = exec::run("docker", &["logs", "--tail", "300", "--timestamps", id], exec::LONG)?;
    Ok(format!("{}{}", o.stdout, o.stderr))
}

// ---------------------------------------------------------------------------------------------
// Databases

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DbService {
    pub name: &'static str,
    pub unit: Option<String>,
    pub active: Option<String>,
    pub port: u16,
    pub listening: bool,
    pub process: Option<String>,
    pub client: Option<String>,
    pub connect: String,
}

pub fn databases() -> Vec<DbService> {
    let socks = crate::sockets::all();
    let units = exec::run_ok("systemctl", &["list-unit-files", "--type=service", "--no-legend", "--no-pager"], exec::SHORT).unwrap_or_default();
    let defs: [(&str, &[&str], u16, &str, &str); 4] = [
        ("PostgreSQL", &["postgresql.service"], 5432, "psql", "psql -h localhost -U postgres"),
        ("MySQL / MariaDB", &["mariadb.service", "mysql.service"], 3306, "mysql", "mysql -h 127.0.0.1 -u root -p"),
        ("MongoDB", &["mongod.service", "mongodb.service"], 27017, "mongosh", "mongosh mongodb://localhost:27017"),
        ("Redis", &["redis-server.service", "redis.service"], 6379, "redis-cli", "redis-cli -h localhost"),
    ];
    defs.iter()
        .map(|(name, unit_names, port, client, connect)| {
            let unit = unit_names.iter().find(|u| units.lines().any(|l| l.starts_with(*u))).map(|u| u.to_string());
            let active = unit.as_ref().and_then(|u| exec::run("systemctl", &["is-active", u], exec::SHORT).ok().map(|o| o.stdout.trim().to_string()));
            let s = socks.iter().find(|s| s.state == "LISTEN" && s.local_port == *port);
            DbService { name, unit, active, port: *port, listening: s.is_some(), process: s.and_then(|s| s.process.clone()).or_else(|| s.map(|_| "docker or another user".into())), client: crate::environment::which(client).map(|p| p.to_string_lossy().into_owned()), connect: connect.to_string() }
        })
        .collect()
}

pub fn sqlite_files() -> Vec<(String, u64)> {
    let mut out = Vec::new();
    scan_home(5, |d| {
        if let Ok(rd) = fs::read_dir(d) {
            for e in rd.flatten() {
                let p = e.path();
                if p.extension().is_some_and(|x| x == "db" || x == "sqlite" || x == "sqlite3") {
                    let mut head = [0u8; 16];
                    if fs::File::open(&p).and_then(|mut f| std::io::Read::read_exact(&mut f, &mut head)).is_ok() && &head == b"SQLite format 3\0" {
                        out.push((p.to_string_lossy().into_owned(), e.metadata().map(|m| m.len()).unwrap_or(0)));
                    }
                }
            }
        }
        out.len() > 300
    });
    out
}

// ---------------------------------------------------------------------------------------------
// Commands

use crate::commands::{blocking, record_in};
use tauri::AppHandle;

#[tauri::command]
pub async fn dev_toolchains() -> AppResult<Vec<Toolchain>> {
    blocking(|| Ok(toolchains())).await
}

#[tauri::command]
pub async fn dev_venvs() -> AppResult<Vec<Venv>> {
    blocking(|| Ok(venvs())).await
}

#[tauri::command]
pub async fn dev_env() -> AppResult<EnvInfo> {
    blocking(|| Ok(env_info())).await
}

#[tauri::command]
pub async fn dev_set_env(app: AppHandle, key: String, value: Option<String>) -> AppResult<()> {
    let target = key.clone();
    let action = if value.is_some() { "set variable" } else { "remove variable" };
    let r = blocking(move || set_env(&key, value.as_deref())).await;
    record_in(&app, "developer", action, &target, &r);
    r
}

#[tauri::command]
pub async fn dev_servers() -> AppResult<Vec<LocalServer>> {
    blocking(|| Ok(local_servers())).await
}

#[tauri::command]
pub async fn dev_repos(sizes: bool) -> AppResult<Vec<Repo>> {
    blocking(move || Ok(repos(sizes))).await
}

#[tauri::command]
pub async fn dev_repo_details(path: String) -> AppResult<RepoDetails> {
    blocking(move || repo_details(&path)).await
}

#[tauri::command]
pub async fn dev_git_config() -> AppResult<(Vec<(String, String)>, Option<String>)> {
    blocking(|| Ok((git_config(), gh_status()))).await
}

#[tauri::command]
pub async fn dev_ssh() -> AppResult<(Vec<SshKey>, Vec<SshHost>)> {
    blocking(|| Ok((ssh_keys(), ssh_hosts()))).await
}

#[tauri::command]
pub async fn dev_ssh_generate(app: AppHandle, name: String, comment: String, passphrase: String) -> AppResult<String> {
    let target = name.clone();
    let r = blocking(move || ssh_generate(&name, &comment, &passphrase)).await;
    record_in(&app, "developer", "generate SSH key", &target, &r);
    r
}

#[tauri::command]
pub async fn dev_docker() -> AppResult<Docker> {
    blocking(|| Ok(docker())).await
}

#[tauri::command]
pub async fn dev_docker_action(app: AppHandle, kind: String, action: String, id: String) -> AppResult<String> {
    let target = format!("{kind} {id}");
    let a = action.clone();
    let r = blocking(move || docker_action(&kind, &action, &id)).await;
    record_in(&app, "docker", &a, &target, &r);
    r
}

#[tauri::command]
pub async fn dev_docker_logs(id: String) -> AppResult<String> {
    blocking(move || docker_logs(&id)).await
}

#[tauri::command]
pub async fn dev_databases() -> AppResult<(Vec<DbService>, Vec<(String, u64)>)> {
    blocking(|| Ok((databases(), sqlite_files()))).await
}
