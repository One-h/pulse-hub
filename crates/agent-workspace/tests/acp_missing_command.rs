use agent_workspace::{AcpAgentConfig, AcpClient, AcpError};

#[tokio::test]
async fn distinguishes_missing_command_from_missing_spawn_directory() {
    let cwd = std::env::temp_dir();
    let missing = cwd.join(format!("missing-agent-{}", uuid::Uuid::new_v4()));
    let mut config = AcpAgentConfig {
        command: missing.display().to_string(),
        args: vec![],
        cwd: cwd.display().to_string(),
    };
    assert!(matches!(
        AcpClient::spawn(&config).await,
        Err(AcpError::MissingCommand(cmd)) if cmd == config.command
    ));
    config.cwd = missing.display().to_string();
    assert!(matches!(
        AcpClient::spawn(&config).await,
        Err(AcpError::InvalidCwd(dir)) if dir == config.cwd
    ));
}
