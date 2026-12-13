use agent_workspace::{
    build_auto_deliver_artifacts_guidance_for_locale, build_mcp_observer_instructions,
    build_observer_system_prompt,
};
use hub_contracts::desktop::ResolvedLocale;
use std::path::PathBuf;

#[test]
fn bilingual_observer_and_main_prompts_list_sketch_color_enum_and_example_without_contradictions() {
    let color_enum = "color(blue|teal|green|orange|red|violet|yellow|pink|gray)";

    for locale in [ResolvedLocale::ZhCn, ResolvedLocale::EnUs] {
        let main = build_auto_deliver_artifacts_guidance_for_locale("acp-346", locale);
        let obs_mcp = build_mcp_observer_instructions("acp-346", locale);
        let obs_sys = build_observer_system_prompt("acp-346", "default", locale);

        if matches!(locale, ResolvedLocale::EnUs) {
            assert!(
                main.chars().count() <= 1100,
                "en-US main guidance exceeded 1100-char budget: {}",
                main.chars().count()
            );
        } else {
            assert!(
                main.chars().count() <= 1100,
                "zh-CN main guidance exceeded 1100-char budget: {}",
                main.chars().count()
            );
        }

        for prompt in [&main, &obs_mcp, &obs_sys] {
            assert!(
                prompt.contains(color_enum),
                "prompt for {:?} missing explicit color enum '{color_enum}':\n{prompt}",
                locale
            );
            assert!(
                prompt.contains("\"color\":\"green\",\"fill\":true"),
                "prompt for {:?} missing 1-line colored filled sketch example:\n{prompt}",
                locale
            );
            assert!(
                prompt.contains("id,kind,x,y,w,h,text,label,color,fill"),
                "prompt for {:?} missing sketch field cheat sheet:\n{prompt}",
                locale
            );

            for contradictory in [
                "保持色彩克制",
                "克制配色",
                "restrain colors",
                "colors restrained",
            ] {
                assert!(
                    !prompt.contains(contradictory),
                    "prompt for {:?} still contains contradictory phrase '{contradictory}':\n{prompt}",
                    locale
                );
            }
        }

        if matches!(locale, ResolvedLocale::EnUs) {
            for prompt in [&main, &obs_mcp, &obs_sys] {
                assert!(
                    !prompt
                        .chars()
                        .any(|c| ('\u{4e00}'..='\u{9fff}').contains(&c)),
                    "en-US prompt must not contain CJK characters:\n{prompt}"
                );
            }
        }
    }

    let frontend_agent_cfg = std::fs::read_to_string(
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../src/features/agent/model/agentConfig.ts"),
    )
    .expect("read src/features/agent/model/agentConfig.ts");
    assert!(frontend_agent_cfg.contains(color_enum));
    assert!(frontend_agent_cfg.contains("\"color\":\"green\",\"fill\":true"));
    assert!(!frontend_agent_cfg.contains("克制配色"));
    assert!(!frontend_agent_cfg.contains("restrain colors"));
}
