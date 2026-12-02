use tiller_core::{ProjectRouting, Run, Workbench};

pub(super) const MAX_TOKEN_BUDGET: u64 = 100_000_000;

pub(super) fn settings(data: &Workbench, id: Option<&str>) -> ProjectRouting {
    data.projects
        .iter()
        .find(|project| Some(project.id.as_str()) == id)
        .map(|project| project.routing.clone())
        .unwrap_or_default()
}

pub(super) fn check_budget(run: &Run, policy: &ProjectRouting) -> Result<(), String> {
    if let Some(budget) = policy.token_budget
        && let Some(used) = run.routing_tokens
        && used >= budget
    {
        return Err(format!(
            "Run reached its {budget}-token budget ({used} tokens metered by Pi). Raise or clear the project budget before resuming."
        ));
    }
    Ok(())
}

pub(super) fn fallback(
    run: &Run,
    policy: &ProjectRouting,
    connector_started: bool,
) -> Result<&'static str, String> {
    if !policy.switch_on_limit {
        return Err(format!(
            "{} reported a usage limit. Resume with the other model or enable switching in Manage projects.",
            run.model
        ));
    }
    if run.reviewed_input.is_some() {
        return Err(format!(
            "{} reported a usage limit. Retry with the reviewed model or start a new run and review it with the other model.",
            run.model
        ));
    }
    if connector_started {
        return Err(format!(
            "{} reported a usage limit after a connector call started. Check the connector history before resuming.",
            run.model
        ));
    }
    if run.fallback_from.is_some() {
        return Err(format!(
            "{} reported a usage limit. This run has already switched automatically once.",
            run.model
        ));
    }
    match run.model.as_str() {
        "GPT" => Ok("Claude"),
        "Claude" => Ok("GPT"),
        _ => Err("Unknown run model.".into()),
    }
}
