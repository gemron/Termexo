use super::{events::Notice, transport::Content};
use crate::{
    remote::mail_links::{Link, MINUTES},
    third_party_notifications::content::NotificationKind as Kind,
};

fn escape(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}
pub(super) fn label(value: &str) -> String {
    value
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .filter(|c| {
            !c.is_control() && !matches!(*c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}')
        })
        .take(86)
        .collect()
}

pub(super) fn render(
    notice: Option<&Notice>,
    link: Option<&Link>,
    english: bool,
    links_enabled: bool,
) -> Content {
    let tr = |en: &'static str, zh: &'static str| if english { en } else { zh };
    let (heading, description, color) = match notice.map(|n| n.kind) {
        None => (
            tr("Test email", "测试邮件"),
            tr(
                "Delivery works. This mailbox can receive Termexo notifications.",
                "邮件已送达，此邮箱可以接收 Termexo 通知。",
            ),
            "#087e67",
        ),
        Some(Kind::Input) => (
            tr("Waiting for input", "等待输入"),
            tr(
                "Your agent needs a reply to continue.",
                "Agent 需要你的回复才能继续。",
            ),
            "#0369a1",
        ),
        Some(Kind::Approval) => (
            tr("Approval requested", "等待审批"),
            tr(
                "Review the request in the terminal. Opening the link does not approve it.",
                "请到终端核对请求。打开链接不会自动批准任何操作。",
            ),
            "#a85908",
        ),
        Some(Kind::Error) => (
            tr("Needs attention", "运行异常"),
            tr(
                "The task encountered an error or a rate limit. Check the terminal for details.",
                "运行出错或触发了限流，请查看终端了解详情。",
            ),
            "#ba3636",
        ),
        Some(Kind::Completed) => (
            tr("Task complete", "任务已完成"),
            tr(
                "The task has finished. You can review the result.",
                "任务已结束，可以查看结果了。",
            ),
            "#087e67",
        ),
    };
    let context = notice
        .map(|n| {
            [&n.workspace, &n.name, &n.agent]
                .iter()
                .map(|v| label(v))
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
                .join(" · ")
        })
        .unwrap_or_default();
    let mut subject = format!("Termexo · {heading}");
    if !context.is_empty() {
        subject.push_str(" · ");
        subject.push_str(&context);
    }
    let mut plain = format!("{subject}\n\n{description}");
    let action = tr("Open terminal and reply", "查看并回复");
    let hint = if link.is_some() {
        if english {
            format!("One-time link, valid for {MINUTES} minutes. Anyone with this link can view and type in this terminal. Do not forward it.")
        } else {
            format!(
                "一次性链接，{MINUTES} 分钟内有效。持有链接的人可以查看并操作此终端，请勿转发。"
            )
        }
    } else if notice.is_none() {
        tr(
            "This test contains no terminal access link.",
            "测试邮件不包含终端访问链接。",
        )
        .to_string()
    } else if links_enabled {
        tr(
            "No secure address or live terminal is available. Open Termexo on the host.",
            "当前没有可用的安全远程地址或终端已结束，请在主机上打开 Termexo。",
        )
        .to_string()
    } else {
        tr(
            "Open Termexo on the host to see details.",
            "请在主机上打开 Termexo 查看详情。",
        )
        .to_string()
    };
    let button = if let Some(link) = link {
        plain.push_str(&format!("\n\n{action}\n{}", link.url));
        format!(
            r#"<p style="margin:24px 0"><a href="{}" style="display:inline-block;padding:14px 24px;background:#0976be;color:white;border-radius:9px;text-decoration:none;font-weight:600">{action} &#8594;</a></p>"#,
            escape(&link.url)
        )
    } else {
        String::new()
    };
    let footer = tr(
        "Replies to this email do not reach the terminal.",
        "直接回复邮件不会写入终端。",
    );
    plain.push_str(&format!("\n\n{hint}\n{footer}"));
    let context = escape(&context);
    let lang = tr("en", "zh-CN");
    let html = format!(
        r#"<!doctype html><html lang="{lang}"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:24px 12px;background:#edf3f8;color:#142839;font:16px/1.6 -apple-system,BlinkMacSystemFont,Segoe UI,sans-serif">
<div style="margin:auto;max-width:520px;border:1px solid #dae5ec;border-radius:16px;background:white;overflow:hidden">
<div style="background:#122535;color:#fff;font:bold 17px/1.5 monospace;padding:16px 24px"><span style="color:#62d8fa">&gt;_</span> Termexo</div>
<div style="padding:24px"><h1 style="margin:0;font-size:23px;line-height:1.4;color:{color}">{heading}</h1>
<p style="font-weight:600;overflow-wrap:anywhere;margin:12px 0">{context}</p>
<p style="color:#41576b;margin:8px 0">{description}</p>{button}
<div style="margin-top:22px;padding-top:15px;border-top:1px solid #dce6ee;font-size:13px;color:#516778">{hint}<br>{footer}</div></div></div></body></html>"#
    );
    Content {
        subject,
        plain,
        html,
    }
}
