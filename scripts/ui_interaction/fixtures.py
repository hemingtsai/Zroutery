"""Common configuration, gateway, catalogue and cutover fixtures."""
from __future__ import annotations


BASE_CONFIG = {
    "server": {
        "host": "127.0.0.1",
        "port": 8787,
        "require_auth": True,
        "auth_token": "",
        "autostart": True,
        "allow_cors": False,
        "cors_origins": [],
        "max_body_mib": 32,
        "log_limit": 500,
        "bypass_proxy": False,
    },
    "routing": {
        "strategy": "priority",
        "failover": True,
        "max_attempts": 3,
        "break_after_failures": 3,
        "cooldown_secs": 60,
        "unknown_model_fallback": None,
        "client_aliases": {},
        "match_claude_names": True,
        "scoring": {
            "price_weight": 0.5,
            "latency_weight": 0.5,
            "reference_input_tokens": 1000,
            "reference_output_tokens": 500,
        },
        "elect_on_start": True,
        "naming_style": "anthropic",
    },
    "classifier": {
        "enabled": True,
        "strategy": "priority",
        "failover": True,
        "max_attempts": 2,
        "candidates": [
            {"model": "deepseek-deepseek-chat", "priority": 10, "enabled": True},
            {"model": "anthropic-mystery", "priority": 20, "enabled": True},
        ],
        "detection": {
            "enabled": True,
            "minimum_confidence": 0.85,
            "builtins": {
                "anthropic_beta": True,
                "xml_classifier_signature": True,
                "model_1m_signature": True,
            },
            "signatures": [],
        },
    },
    "window": {"launch_on_login": False, "silent_start": False, "keep_in_tray": True},
    "vision": {"enabled": False, "model": None, "placeholder": "[Unsupported Image]"},
    "balances": {"enabled": True, "interval_secs": 300},
    "providers": [
        {
            "id": "deepseek",
            "name": "DeepSeek",
            "kind": "openai_compatible",
            "base_url": "https://api.deepseek.com/v1",
            "key_ref": "provider:deepseek",
            "extra_headers": {},
            "client_profile": "auto",
            "bearer_auth": False,
            "enabled": True,
            "timeout_secs": 600,
            "connect_timeout_secs": 15,
            "anthropic_version": None,
            "balance": {"preset": "none", "custom": None},
            "quirks": {
                "use_max_completion_tokens": False,
                "drop_temperature": False,
                "drop_top_p": False,
                "drop_stop": False,
                "stream_usage": True,
                "system_as_developer": False,
                "send_reasoning_effort": False,
            },
        },
        {
            "id": "anthropic",
            "name": "Anthropic",
            "kind": "anthropic",
            "base_url": "https://api.anthropic.com",
            "key_ref": "provider:anthropic",
            "extra_headers": {},
            "client_profile": "claude_code",
            "bearer_auth": False,
            "enabled": True,
            "timeout_secs": 600,
            "connect_timeout_secs": 15,
            "anthropic_version": None,
            "balance": {"preset": "none", "custom": None},
            "quirks": {
                "use_max_completion_tokens": False,
                "drop_temperature": False,
                "drop_top_p": False,
                "drop_stop": False,
                "stream_usage": True,
                "system_as_developer": False,
                "send_reasoning_effort": False,
            },
        },
    ],
    "models": [
        {
            "provider_id": "deepseek",
            "upstream_model": "deepseek-chat",
            "tier": "standard",
            "priority": 0,
            "weight": 1,
            "enabled": True,
            "capabilities": {
                "vision": False,
                "tools": True,
                "thinking": False,
                "structured_output": False,
                "audio": False,
                "video": False,
                "files": False,
            },
            "display_name": None,
            "aliases": [],
            "max_output_tokens": None,
            "pricing": None,
        },
        {
            "provider_id": "anthropic",
            "upstream_model": "mystery",
            "tier": None,
            "priority": 0,
            "weight": 1,
            "enabled": True,
            "capabilities": {
                "vision": False,
                "tools": True,
                "thinking": False,
                "structured_output": False,
                "audio": False,
                "video": False,
                "files": False,
            },
            "display_name": None,
            "aliases": [],
            "max_output_tokens": None,
            "pricing": None,
        },
    ],
    "budgets": [],
}


SERVER_STATUS = {
    "running": True,
    "address": "127.0.0.1:8787",
    "base_url": "http://127.0.0.1:8787",
    "host": "127.0.0.1",
    "port": 8787,
    "require_auth": True,
    "token_hint": "zr-\u2026test",
    "exposed": False,
}


KEYS = {"deepseek": True, "anthropic": False}


# The cutover seed, in the one shape a record starts in. A fresh record is
# `detected`, which is the only state that admits a run — the state machine takes
# Detected -> Prepared once — so this is what the run path has to be driven from.
def _cutover_query(status, **extra):
    return {
        "migration": {
            "status": status,
            "previews": [
                {
                    "agent": agent,
                    "config_path": path,
                    "fingerprint": "fp-" + agent,
                    "blocked_reason": None,
                    "steps": [
                        {
                            "kind": kind,
                            "description": description,
                            "reversible": kind == "copy_config",
                            "params": params,
                        }
                        for kind, description, params in (
                            # The descriptions here deliberately leave the
                            # values out, because the gate is that the window
                            # words the step with them. A fixture whose
                            # description already named the port and the file
                            # would make the window's sentence and the
                            # backend's sentence the same string, and a gate
                            # that cannot tell them apart is a gate that
                            # cannot fail.
                            (
                                "stop_external",
                                "check whether the client is still running",
                                {
                                    "subject": agent,
                                    "port": None,
                                    "path": None,
                                    "url": None,
                                },
                            ),
                            (
                                "start_zroutery",
                                "check that the port is free",
                                {
                                    "subject": None,
                                    "port": 8787,
                                    "path": None,
                                    "url": None,
                                },
                            ),
                            (
                                "copy_config",
                                "install the staged document",
                                {
                                    "subject": None,
                                    "port": None,
                                    "path": path,
                                    "url": None,
                                },
                            ),
                            (
                                "verify_endpoint",
                                "confirm the endpoint answers as Zroutery",
                                {
                                    "subject": None,
                                    "port": None,
                                    "path": None,
                                    "url": "http://127.0.0.1:8787/health",
                                },
                            ),
                        )
                    ],
                }
                for agent, path in (
                    ("claude", "C:/Users/dev/.claude/settings.json"),
                    ("codex", "C:/Users/dev/.codex/config.toml"),
                    ("opencode", "C:/Users/dev/.config/opencode/opencode.json"),
                )
            ]
            + [
                {
                    "agent": "gemini",
                    "config_path": None,
                    "fingerprint": "fp-gemini",
                    "blocked_reason": "this build has no migration adapter for gemini",
                    "steps": [],
                }
            ],
            **extra,
        }
    }


# A provider that publishes a catalogue, so the drawer's catalogue table has a
# row in it and the tier dropdown on that row can be read.
PROVIDER_CATALOGUE_QUERY = {
    "catalogues": {
        "deepseek": [
            {
                "id": "deepseek-chat",
                "pricing": {"input": 0.001, "output": 0.002},
                "free": False,
            }
        ]
    }
}


CUTOVER_QUERY = _cutover_query(
    {
        "state": "detected",
        "interrupted": False,
        "has_snapshot": False,
        "snapshot_files": [],
        "durable": True,
        "persist_error": None,
        "owned_processes": [],
    }
)


# The same page after a run that failed partway. This is the one state that
# permits a rollback, so it is the state the undo has to be driven from, and the
# answer that matters is the one where the machine reached RolledBack and no
# byte came back: the defect this whole surface is built against is a panel that
# reads `state` and tells the user their file was restored.
CUTOVER_FAILED_QUERY = _cutover_query(
    {
        "state": "failed",
        "interrupted": True,
        "has_snapshot": True,
        "snapshot_files": ["C:/Users/dev/.claude/settings.json"],
        "durable": True,
        "persist_error": None,
        "owned_processes": [],
    },
    rollbackAnswer={
        "state": "rolled_back",
        "steps_completed": 0,
        "steps_total": 0,
        "errors": [],
        "warnings": [],
        "duration_ms": 3,
        "rolled_back": False,
        "restored_files": [],
        "failed_restores": [],
    },
)
