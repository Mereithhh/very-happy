// Frozen approvals from CLI v0.2.261.
export const OFFICIAL_CATALOG_V1 = {
    "github-pr-watch": {
        "manifest": {
            "schema": "vh-plugin/v1",
            "id": "github-pr-watch",
            "name": "GitHub PR Watch",
            "version": "0.1.0",
            "description": "Watch open pull requests and CI checks for a local Git repo, show live status in a session widget, and push failing-check decision cards.",
            "publisher": {
                "name": "Very Happy"
            },
            "icon": "code",
            "minApi": 1,
            "permissions": [
                "sidebar",
                "panel",
                "decisions",
                "session.widget"
            ],
            "sidebar": {
                "title": "PR Watch",
                "panel": "main"
            },
            "panels": [
                {
                    "id": "main",
                    "title": "Pull Requests",
                    "upstream": "http://127.0.0.1:4311",
                    "entry": "/"
                }
            ],
            "callback": {
                "url": "http://127.0.0.1:4311/vh/callback"
            },
            "sessionWidget": true
        },
        "digest": "dbc916edfe8cf35bf0fe66848f5fa6797940e9f61168e6197892805e01e719bd"
    },
    "gpu-job-monitor": {
        "manifest": {
            "schema": "vh-plugin/v1",
            "id": "gpu-job-monitor",
            "name": "GPU & Job Monitor",
            "version": "0.1.0",
            "description": "Live GPU utilization, VRAM, temperature, and compute-process telemetry panel with mobile Needs-you alerts on high VRAM, heat, or watched job exit.",
            "publisher": {
                "name": "Very Happy"
            },
            "icon": "server",
            "minApi": 1,
            "permissions": [
                "sidebar",
                "panel",
                "decisions"
            ],
            "sidebar": {
                "title": "GPU Monitor",
                "panel": "main"
            },
            "panels": [
                {
                    "id": "main",
                    "title": "GPU & Jobs",
                    "upstream": "http://127.0.0.1:4312",
                    "entry": "/"
                }
            ],
            "callback": {
                "url": "http://127.0.0.1:4312/vh/callback"
            }
        },
        "digest": "770cdba2f3a4635d98941324c54e8f5f726ceda9d564ffc3675bccdb9f948812"
    },
    "deploy-approval-gate": {
        "manifest": {
            "schema": "vh-plugin/v1",
            "id": "deploy-approval-gate",
            "name": "Deploy Approval Gate",
            "version": "0.1.0",
            "description": "Human-in-the-loop release and high-risk action approval gate: scripts submit requests and block until you tap Approve or Reject on mobile or web.",
            "publisher": {
                "name": "Very Happy"
            },
            "icon": "shield",
            "minApi": 1,
            "permissions": [
                "sidebar",
                "panel",
                "decisions"
            ],
            "sidebar": {
                "title": "Approvals",
                "panel": "main"
            },
            "panels": [
                {
                    "id": "main",
                    "title": "Approval Gate",
                    "upstream": "http://127.0.0.1:4313",
                    "entry": "/"
                }
            ],
            "callback": {
                "url": "http://127.0.0.1:4313/vh/callback"
            }
        },
        "digest": "37866139548362ff9b98c06c8cce0fed7094ea8eaaaf36382eb92ed981c6af45"
    },
    "hello-board": {
        "manifest": {
            "schema": "vh-plugin/v1",
            "id": "hello-board",
            "name": "Hello Board",
            "version": "0.1.0",
            "description": "Demo of all four extension points: a counter panel, a sidebar badge, decision cards and a session widget.",
            "publisher": {
                "name": "Example"
            },
            "icon": "kanban",
            "minApi": 1,
            "permissions": [
                "sidebar",
                "panel",
                "decisions",
                "session.widget"
            ],
            "sidebar": {
                "title": "Hello",
                "panel": "main"
            },
            "panels": [
                {
                    "id": "main",
                    "title": "Counter",
                    "upstream": "http://127.0.0.1:4310",
                    "entry": "/"
                }
            ],
            "callback": {
                "url": "http://127.0.0.1:4310/vh/callback"
            },
            "sessionWidget": true
        },
        "digest": "f947bdf1a2ee1bdd353bce3e9406018ffc6ab75c155c9efaacd3e6e5f7fee554"
    }
} as const;
