#[cfg(windows)]
mod gate_process_windows;

#[cfg(all(test, windows))]
mod tests {
    use super::gate_process_windows;
    use std::{process::Stdio, time::Duration};
    use tokio::{
        io::{AsyncBufReadExt, BufReader},
        process::Command,
    };

    fn node() -> Command {
        let executable = std::env::var_os("TILLER_GATE_NODE").expect("Node fixture executable");
        let mut command = Command::new(executable);
        command
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        command
    }

    #[tokio::test]
    async fn stops_a_detached_descendant_before_it_can_write() {
        let dir = tempfile::tempdir().unwrap();
        let marker = dir.path().join("late-effect");
        let mut command = node();
        command.env("TILLER_GATE_MARKER", &marker).args(["-e", r#"
            const {spawn}=require('node:child_process');
            spawn(process.execPath,['-e',"setTimeout(()=>require('fs').writeFileSync(process.env.TILLER_GATE_MARKER,'late'),1500)"],{detached:true,stdio:'ignore'});
            console.log('ready'); setInterval(()=>{},1000);
        "#]);
        let (mut child, job) = gate_process_windows::spawn(command).unwrap();
        let mut stdout = BufReader::new(child.stdout.take().unwrap());
        let mut line = String::new();
        tokio::time::timeout(Duration::from_secs(10), stdout.read_line(&mut line))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(line.trim(), "ready");
        gate_process_windows::terminate(&job).await.unwrap();
        tokio::time::timeout(Duration::from_secs(5), child.wait())
            .await
            .unwrap()
            .unwrap();
        tokio::time::sleep(Duration::from_secs(2)).await;
        assert!(
            !marker.exists(),
            "detached descendant wrote after gate termination"
        );
    }

    #[tokio::test]
    async fn preserves_a_successful_process_result() {
        let mut command = node();
        command.args(["-e", "console.log('passed')"]);
        let (mut child, job) = gate_process_windows::spawn(command).unwrap();
        let status = tokio::time::timeout(Duration::from_secs(10), child.wait())
            .await
            .unwrap()
            .unwrap();
        assert!(status.success());
        gate_process_windows::terminate(&job).await.unwrap();
    }
}
