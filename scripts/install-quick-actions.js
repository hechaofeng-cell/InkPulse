'use strict';

const { execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PROJECT_DIR = path.resolve(__dirname, '..');
const SERVICES_DIR = path.join(os.homedir(), 'Library', 'Services');
const TRIGGER_SCRIPT = path.join(PROJECT_DIR, 'scripts', 'quick-trigger.sh');

const WORKFLOWS = [
  {
    name: 'InkPulse 随身助手',
    bundleId: 'com.wpsai.rewriter.service.assistant',
    mode: 'assistant',
    defaultShortcut: '~ '
  },
  {
    name: 'WPS AI 划词朗读',
    bundleId: 'com.wpsai.rewriter.service.read',
    mode: 'read',
    defaultShortcut: '^~s'
  },
  {
    name: 'WPS AI 截图识别',
    bundleId: 'com.wpsai.rewriter.service.vision',
    mode: 'vision',
    defaultShortcut: '^~o'
  },
  {
    name: 'WPS AI 划词翻译',
    bundleId: 'com.wpsai.rewriter.service.translate',
    mode: 'translate',
    defaultShortcut: '^~t' // Control + Option + T
  },
  {
    name: 'WPS AI 划词润色',
    bundleId: 'com.wpsai.rewriter.service.polish',
    mode: 'polish',
    defaultShortcut: '^~r' // Control + Option + R
  }
];

function escapeXml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildInfoPlist(wf) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>CFBundleDevelopmentRegion</key>
	<string>zh_CN</string>
	<key>CFBundleExecutable</key>
	<string></string>
	<key>CFBundleIdentifier</key>
	<string>${escapeXml(wf.bundleId)}</string>
	<key>CFBundleInfoDictionaryVersion</key>
	<string>6.0</string>
	<key>CFBundleName</key>
	<string>${escapeXml(wf.name)}</string>
	<key>CFBundlePackageType</key>
	<string>BNDL</string>
	<key>CFBundleShortVersionString</key>
	<string>1.0</string>
	<key>CFBundleVersion</key>
	<string>1</string>
	<key>NSServices</key>
	<array>
		<dict>
			<key>NSMenuItem</key>
			<dict>
				<key>default</key>
				<string>${escapeXml(wf.name)}</string>
			</dict>
			<key>NSMessage</key>
			<string>runWorkflowAsService</string>
			<key>NSRequiredContext</key>
			<dict/>
		</dict>
	</array>
</dict>
</plist>
`;
}

function buildDocumentWflow(wf) {
  const actionUuid = crypto.randomUUID().toUpperCase();
  const inputUuid = crypto.randomUUID().toUpperCase();
  const outputUuid = crypto.randomUUID().toUpperCase();
  const cmd = `/bin/bash "${TRIGGER_SCRIPT}" --mode ${wf.mode}`;

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>AMApplicationBuild</key>
	<string>521</string>
	<key>AMApplicationVersion</key>
	<string>2.10</string>
	<key>AMDocumentVersion</key>
	<string>2</string>
	<key>actions</key>
	<array>
		<dict>
			<key>action</key>
			<dict>
				<key>AMAccepts</key>
				<dict>
					<key>Container</key>
					<string>List</string>
					<key>Optional</key>
					<true/>
					<key>Types</key>
					<array>
						<string>com.apple.cocoa.string</string>
					</array>
				</dict>
				<key>AMActionVersion</key>
				<string>2.0.3</string>
				<key>AMApplication</key>
				<array>
					<string>Automator</string>
				</array>
				<key>AMParameterProperties</key>
				<dict>
					<key>COMMAND_STRING</key>
					<dict/>
					<key>CheckedForUserDefaultShell</key>
					<dict/>
					<key>inputMethod</key>
					<dict/>
					<key>shell</key>
					<dict/>
					<key>source</key>
					<dict/>
				</dict>
				<key>AMProvides</key>
				<dict>
					<key>Container</key>
					<string>List</string>
					<key>Types</key>
					<array>
						<string>com.apple.cocoa.string</string>
					</array>
				</dict>
				<key>ActionBundlePath</key>
				<string>/System/Library/Automator/Run Shell Script.action</string>
				<key>ActionName</key>
				<string>Run Shell Script</string>
				<key>ActionParameters</key>
				<dict>
					<key>COMMAND_STRING</key>
					<string>${escapeXml(cmd)}</string>
					<key>CheckedForUserDefaultShell</key>
					<true/>
					<key>inputMethod</key>
					<integer>0</integer>
					<key>shell</key>
					<string>/bin/bash</string>
					<key>source</key>
					<string></string>
				</dict>
				<key>BundleIdentifier</key>
				<string>com.apple.RunShellScript</string>
				<key>CFBundleVersion</key>
				<string>2.0.3</string>
				<key>CanShowSelectedItemsWhenRun</key>
				<false/>
				<key>CanShowWhenRun</key>
				<true/>
				<key>Category</key>
				<array>
					<string>AMCategoryUtilities</string>
				</array>
				<key>Class Name</key>
				<string>RunShellScriptAction</string>
				<key>InputUUID</key>
				<string>${inputUuid}</string>
				<key>Keywords</key>
				<array>
					<string>Shell</string>
					<string>Script</string>
				</array>
				<key>OutputUUID</key>
				<string>${outputUuid}</string>
				<key>UUID</key>
				<string>${actionUuid}</string>
				<key>UnlocalizedApplications</key>
				<array>
					<string>Automator</string>
				</array>
			</dict>
			<key>isViewVisible</key>
			<true/>
		</dict>
	</array>
	<key>connectors</key>
	<dict/>
	<key>workflowMetaData</key>
	<dict>
		<key>serviceInputTypeIdentifier</key>
		<string>com.apple.Automator.nothing</string>
		<key>serviceOutputTypeIdentifier</key>
		<string>com.apple.Automator.nothing</string>
		<key>serviceProcessesInput</key>
		<false/>
		<key>workflowTypeIdentifier</key>
		<string>com.apple.Automator.servicesMenu</string>
	</dict>
</dict>
</plist>
`;
}

function install(targetDir = SERVICES_DIR, workflows = WORKFLOWS) {
  fs.mkdirSync(targetDir, { recursive: true });
  const installed = [];

  for (const wf of workflows) {
    const bundleDir = path.join(targetDir, `${wf.name}.workflow`);
    const contentsDir = path.join(bundleDir, 'Contents');
    const resourcesDir = path.join(contentsDir, 'Resources');
    fs.mkdirSync(resourcesDir, { recursive: true });
    const docContent = buildDocumentWflow(wf);
    fs.writeFileSync(path.join(contentsDir, 'Info.plist'), buildInfoPlist(wf), 'utf8');
    fs.writeFileSync(path.join(contentsDir, 'document.wflow'), docContent, 'utf8');
    fs.writeFileSync(path.join(resourcesDir, 'document.wflow'), docContent, 'utf8');
    installed.push(bundleDir);
  }

  if (targetDir === SERVICES_DIR) {
    for (const wf of workflows) {
      if (!wf.defaultShortcut) continue;
      const serviceKey = `${wf.bundleId} - ${wf.name} - runWorkflowAsService`;
      try {
        execFileSync(
          '/usr/bin/defaults',
          [
            'write',
            'pbs',
            'NSServicesStatus',
            '-dict-add',
            serviceKey,
            `{ "enabled_context_menu" = 1; "enabled_services_menu" = 1; "key_equivalent" = "${wf.defaultShortcut}"; "presentation_modes" = { ContextMenu = 1; ServicesMenu = 1; }; }`
          ],
          { timeout: 5000, stdio: 'ignore' }
        );
      } catch (_) {
        // best-effort shortcut registration
      }
    }
    try {
      execFileSync('/System/Library/CoreServices/pbs', ['-update'], { timeout: 5000, stdio: 'ignore' });
    } catch (_) {
      // pbs refresh is best-effort
    }
  }

  return installed;
}

function uninstall(targetDir = SERVICES_DIR) {
  const removed = [];
  for (const wf of WORKFLOWS) {
    const bundleDir = path.join(targetDir, `${wf.name}.workflow`);
    if (fs.existsSync(bundleDir)) {
      fs.rmSync(bundleDir, { recursive: true, force: true });
      removed.push(bundleDir);
    }
  }
  if (targetDir === SERVICES_DIR && removed.length > 0) {
    try {
      execFileSync('/System/Library/CoreServices/pbs', ['-update'], { timeout: 5000, stdio: 'ignore' });
    } catch (_) {
      // best-effort
    }
  }
  return removed;
}

if (require.main === module) {
  const action = process.argv[2] || 'install';
  if (action === 'uninstall') {
    const removed = uninstall();
    console.log(removed.length ? `✓ 已移除 macOS 快捷服务: ${removed.join(', ')}` : 'ℹ️  未发现已安装的 macOS 快捷服务');
  } else {
    const installed = install();
    for (const p of installed) {
      console.log(`✓ 已安装 macOS 系统服务: ${p}`);
    }
  }
}

module.exports = {
  WORKFLOWS,
  install,
  uninstall
};
