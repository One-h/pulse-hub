use std::process::Command;
fn check(code: &str, conn: Connection, token: String) {
    // ruleid: rust-shell-input
    Command::new("sh").arg("-c").arg(code).status();
    // ruleid: rust-shell-input
    std::process::Command::new("cmd.exe").args(["/C", code]).spawn();
    // ruleid: rust-shell-input
    Command::new("/bin/sh").args(&["-c", code]);
    // ruleid: rust-shell-input
    Command::new("cmd").arg("/C").arg(format!("echo {code}"));
    // ok: rust-shell-input
    Command::new("sh").arg("-c").arg("echo ok");
    let mut cmd = std::process::Command::new("sh");
    // ruleid: rust-shell-input
    cmd.arg("-c");
    cmd.arg(code);
    // ok: rust-shell-input
    Command::new("echo").arg(code);
    // ruleid: rust-invalid-tls
    reqwest::Client::builder().danger_accept_invalid_certs(true);
    // ok: rust-invalid-tls
    client.danger_accept_invalid_certs(false);
    // ruleid: rust-formatted-sql
    conn.execute(&format!("DELETE FROM data WHERE id = {}", code), []);
    let sql = format!("SELECT * FROM data WHERE id = {code}");
    // ruleid: rust-formatted-sql
    conn.query_row(&sql, [], map_row);
    // ruleid: rust-formatted-sql
    conn.query(&format!("SELECT {code}"), []);
    // ok: rust-formatted-sql
    conn.query("SELECT * FROM data WHERE id = ?1", [code]);
    // ruleid: rust-unsafe-safety
    let raw = unsafe { call() };
    // ok: rust-unsafe-safety
    // SAFETY: The handle is live until this scope ends.
    unsafe { close(handle) };
    // ruleid: rust-log-secret
    tracing::info!(access_token = %token, "request");
    // ruleid: rust-log-secret
    println!("value={}", config.api_key);
    // ruleid: rust-log-secret
    tracing::warn!("leaked {refresh_token}");
    // ok: rust-log-secret
    tracing::debug!(token_count = n);
}
