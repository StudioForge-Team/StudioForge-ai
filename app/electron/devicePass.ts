/**
 * The full device pass.
 *
 * Roblox Studio's device simulator is scriptable through StudioDeviceSimulatorService, so the app
 * can set a real emulated screen, measure the live interface at that size, capture what it looks
 * like, and put the simulator back afterwards. Everything here is knowledge the model applies to
 * the open place: a device matrix, the Luau used to drive the simulator, a layout audit harness
 * that reports measurable defects, and the order the work has to happen in.
 */

export type DeviceProfile = {
  /** Stable short id used in reports and in the protocol. */
  id: string;
  /** What the profile is called when someone has to pick it by hand in Test → Device emulator. */
  label: string;
  form: "Phone" | "Tablet" | "Desktop" | "Console";
  width: number;
  height: number;
  /** Pixel density the emulator is given, so text scaling is exercised too. */
  density: number;
  orientation: "portrait" | "landscape";
  /** Studio's own preset id when it ships one; otherwise the pass creates the device. */
  presetId?: string;
  /** What this size actually breaks, so the pass looks for it instead of hoping. */
  why: string;
  /** In the default pass. Everything else is added on request. */
  core: boolean;
};

/**
 * Real sizes. Where Studio ships a preset (`presetId`) the pass switches to it, so the emulator
 * matches what a creator sees in the Device emulator list; the rest are created for the pass and
 * removed again when it ends. Sizes are portrait or landscape CSS pixels, not device pixels.
 */
export const DEVICE_MATRIX: DeviceProfile[] = [
  { id: "phone-small", label: "Smallest phone 360×640", form: "Phone", width: 360, height: 640, density: 320, orientation: "portrait", why: "The floor for the whole design: single column, no sidebar, thumb-sized targets, longest labels wrap instead of clipping.", core: true },
  { id: "phone-tall", label: "iPhone 14 390×844", form: "Phone", width: 390, height: 844, density: 460, orientation: "portrait", presetId: "iphone_14", why: "Modern iPhone shape: notches, tall lists, content that must scroll instead of squeezing.", core: true },
  { id: "phone-large", label: "iPhone 16 Pro Max 440×956", form: "Phone", width: 440, height: 956, density: 460, orientation: "portrait", presetId: "iphone_16_pro_max", why: "Bigger phone: layouts tuned only for 360 look sparse and stop being aligned.", core: true },
  { id: "phone-landscape", label: "Phone landscape 844×390", form: "Phone", width: 844, height: 390, density: 460, orientation: "landscape", presetId: "iphone_14", why: "Very short height: vertical bars, modals and keypads run out of room; the top bar eats a sixth of the screen.", core: true },
  { id: "tablet-portrait", label: "iPad 810×1080", form: "Tablet", width: 810, height: 1080, density: 264, orientation: "portrait", presetId: "ipad_9th_generation", why: "Tablet breakpoint: two columns should appear, touch targets stay finger sized, tablet top bar inset differs.", core: true },
  { id: "tablet-landscape", label: "iPad landscape 1080×810", form: "Tablet", width: 1080, height: 810, density: 264, orientation: "landscape", presetId: "ipad_9th_generation", why: "Wide but short: side panels work, tall stacked sections clip.", core: true },
  { id: "tablet-large", label: "iPad Pro 13in 1376×1032", form: "Tablet", width: 1376, height: 1032, density: 264, orientation: "landscape", presetId: "ipad_pro_M5_13in", why: "Almost desktop width: content stretched to full width looks unreadably long.", core: false },
  { id: "desktop-laptop", label: "Average laptop 1366×768", form: "Desktop", width: 1366, height: 768, density: 96, orientation: "landscape", presetId: "average_laptop", why: "The most common desktop size and the shortest: content below the fold, panels that assume 1080p.", core: true },
  { id: "desktop-1080", label: "Desktop 1920×1080", form: "Desktop", width: 1920, height: 1080, density: 96, orientation: "landscape", presetId: "hd_1080", why: "The baseline desktop layout: scale-based sizes must fill it without stretched text.", core: true },
  { id: "desktop-wide", label: "Desktop 2560×1440", form: "Desktop", width: 2560, height: 1440, density: 96, orientation: "landscape", why: "Wide desktop: unscaled offset layouts look tiny, spacing looks uneven.", core: false },
  { id: "desktop-4k", label: "Desktop 3840×2160", form: "Desktop", width: 3840, height: 2160, density: 144, orientation: "landscape", why: "4K with 150% scaling: fixed offsets and small fonts become unreadable, icons blur.", core: true },
  { id: "console-tv", label: "Console 1920×1080", form: "Console", width: 1920, height: 1080, density: 96, orientation: "landscape", presetId: "xbox", why: "Console: larger safe zone, no cursor, everything the player uses must be reachable with the gamepad focus order.", core: true },
  { id: "console-4k", label: "Console 4K 3840×2160", form: "Console", width: 3840, height: 2160, density: 144, orientation: "landscape", why: "Console at 4K on a TV: text size and padding have to hold at couch distance.", core: false },
];

/** Devices the pass creates are named with this prefix, so cleanup removes only its own. */
export const CREATED_DEVICE_PREFIX = "SF pass";

/** The profiles a full pass covers by default: phones, tablets, laptop, 4K desktop and console. */
export const CORE_DEVICES = DEVICE_MATRIX.filter((d) => d.core);

export function findDevice(id: string): DeviceProfile | undefined {
  return DEVICE_MATRIX.find((d) => d.id.toLowerCase() === id.toLowerCase());
}

/** Where the app cannot drive the simulator itself, this is the instruction a user needs. */
export const MANUAL_EMULATOR_STEPS = "In Studio: Test tab → Device emulator, pick the device (or set Custom resolution to the size below). If the Test tab has no Device emulator control, open View → Device emulator first.";

/**
 * Reads the current simulator state and lists the presets Studio ships with.
 * Plugin security: if this errors, the app is not allowed to drive the simulator and the pass
 * switches to asking the user to change the device.
 */
export const DEVICE_DISCOVERY_LUAU = `local ok, Simulator = pcall(function()
	return game:GetService("StudioDeviceSimulatorService")
end)
if not ok or not Simulator then
	return "device-pass: StudioDeviceSimulatorService is not available here. Use the manual emulator steps, or run this from the Edit datamodel."
end
-- Studio throws when no device is active, and that is a normal state: report it, do not fail.
local function read(fn)
	local okCall, value = pcall(fn)
	if not okCall or value == nil then
		return "none"
	end
	return tostring(value)
end
local state = {
	device = read(function() return Simulator:GetDeviceAsync() end),
	resolution = read(function() return Simulator:GetResolutionAsync() end),
	density = read(function() return Simulator:GetPixelDensityAsync() end),
	orientation = read(function() return Simulator:GetOrientationAsync() end),
	scaling = read(function() return Simulator:GetScalingModeAsync() end),
}
state.active = state.device ~= "none"
local list = {}
local okList, devices = pcall(function()
	return Simulator:GetDeviceListAsync()
end)
if okList and devices then
	for _, id in ipairs(devices) do
		local okInfo, info = pcall(function()
			return Simulator:GetDeviceInfoAsync(id)
		end)
		if okInfo and info then
			list[#list + 1] = string.format("%s | %s %sx%s | %s", tostring(id), tostring(info.Name), tostring(info.Width), tostring(info.Height), tostring(info.DeviceForm))
		else
			list[#list + 1] = tostring(id)
		end
	end
end
return game:GetService("HttpService"):JSONEncode({ state = state, presets = list })`;

/**
 * Switches the emulated screen to one matrix profile. Studio's own preset is reused when there is
 * one; anything else is created for the pass and removed again by deviceResetLuau. Orientation is
 * set in its own pcall because desktop and console devices refuse it, which must not fail the swap.
 */
export function deviceApplyLuau(profile: DeviceProfile): string {
  const orientation = profile.orientation === "portrait" ? "Portrait" : "LandscapeLeft";
  const name = `${CREATED_DEVICE_PREFIX} ${profile.label}`;
  return `local ok, S = pcall(function()
	return game:GetService("StudioDeviceSimulatorService")
end)
if not ok or not S then
	return "device-pass: the simulator is not available; switch to ${profile.label} by hand instead."
end
local okSet, err = pcall(function()
${profile.presetId ? `	S:SetDeviceAsync("${profile.presetId}")` : `	for _, id in ipairs(S:GetDeviceListAsync()) do
		local info = S:GetDeviceInfoAsync(id)
		if info and tostring(info.Name) == "${name}" then
			S:RemoveDeviceAsync(id)
		end
	end
	local made = S:CreateDeviceAsync({
		Name = "${name}",
		Width = ${profile.width},
		Height = ${profile.height},
		PixelDensity = ${profile.density},
		DeviceForm = Enum.DeviceForm.${profile.form},
	})
	S:SetDeviceAsync(made)`}
end)
if not okSet then
	return "device-pass: could not switch to ${profile.label}: " .. tostring(err) .. ". Use the manual emulator steps instead."
end
local note = ""
local okTurn, turnErr = pcall(function()
	S:SetOrientationAsync(Enum.ScreenOrientation.${orientation})
end)
if not okTurn then
	note = " (orientation left as it was: " .. tostring(turnErr) .. ")"
end
return string.format("device-pass: ${profile.label} active at %s, density %d, orientation %s%s", tostring(S:GetResolutionAsync()), S:GetPixelDensityAsync(), tostring(S:GetOrientationAsync()), note)`;
}

/**
 * Puts the simulator back the way the pass found it: every device the pass created is removed, and
 * the device (and orientation) that was active before the pass is restored. Fill in the two values
 * from the discovery output; leaving them empty means "no emulation", which is also a valid restore.
 */
export function deviceResetLuau(snapshot?: { device?: string; orientation?: string }): string {
  const device = snapshot?.device && snapshot.device !== "default" ? snapshot.device : "";
  const orientation = (snapshot?.orientation ?? "").replace(/^Enum\.ScreenOrientation\./, "");
  return `local previous = "${device}" -- the device id the discovery reported; empty means no emulation
local wasOriented = "${orientation}" -- the orientation from the discovery output
local ok, S = pcall(function()
	return game:GetService("StudioDeviceSimulatorService")
end)
if not ok or not S then
	return "device-pass: nothing to reset."
end
local removed = 0
for _, id in ipairs(S:GetDeviceListAsync()) do
	local info = S:GetDeviceInfoAsync(id)
	if info and tostring(info.Name):sub(1, ${CREATED_DEVICE_PREFIX.length}) == "${CREATED_DEVICE_PREFIX}" then
		S:RemoveDeviceAsync(id)
		removed = removed + 1
	end
end
local notes = {}
if previous ~= "" then
	local okBack, backErr = pcall(function()
		S:SetDeviceAsync(previous)
	end)
	if not okBack then
		table.insert(notes, "could not restore " .. previous .. ": " .. tostring(backErr))
	end
else
	pcall(function()
		S:StopSimulationAsync()
	end)
end
if wasOriented ~= "" then
	local okTurn = pcall(function()
		S:SetOrientationAsync(Enum.ScreenOrientation[wasOriented])
	end)
	if not okTurn then
		table.insert(notes, "orientation left at " .. tostring(S:GetOrientationAsync()))
	end
end
local tail = #notes > 0 and (" (" .. table.concat(notes, "; ") .. ")") or ""
-- After a stop there may be no active device, and every getter throws in that state.
local function read(fn)
	local okCall, value = pcall(fn)
	if not okCall or value == nil then
		return "none"
	end
	return tostring(value)
end
return string.format("device-pass: removed %d pass device(s); simulator is %s at %s, density %s, orientation %s.%s", removed, read(function() return S:GetDeviceAsync() end), read(function() return S:GetResolutionAsync() end), read(function() return S:GetPixelDensityAsync() end), read(function() return S:GetOrientationAsync() end), tail)`;
}

/** The default restore, for when the earlier state was not recorded. */
export const DEVICE_RESET_LUAU = deviceResetLuau();

/**
 * Runs in the Client datamodel during a playtest and reports measurable layout defects at the
 * viewport that is live right now. It measures, it does not judge: every line is a fact with the
 * instance path, so the model can open the exact frame and decide.
 */
export const DEVICE_AUDIT_LUAU = `-- Device pass audit: measures the rendered interface at the current viewport and reports defects.
local Players = game:GetService("Players")
local GuiService = game:GetService("GuiService")
local HttpService = game:GetService("HttpService")
local MIN_TOUCH = 44
local MIN_TEXT = 12
local MAX_ISSUES = 120
local camera = workspace.CurrentCamera
local viewport = camera and camera.ViewportSize or Vector2.new(0, 0)
local inset = GuiService:GetGuiInset()
local player = Players.LocalPlayer
local playerGui = player and player:FindFirstChildOfClass("PlayerGui")
local report = {
	viewport = string.format("%dx%d", viewport.X, viewport.Y),
	inset = string.format("%d,%d", inset.X, inset.Y),
	screenGuis = 0,
	measured = 0,
	skipped = {},
	issues = {},
	counts = {},
}
-- Roblox's own mobile controls are not the developer's UI, so they are not reported as defects.
local BUILT_IN = { TouchGui = true, TouchControlFrame = true, PlayerList = true, Chat = true, BubbleChat = true }
local function note(kind, path, detail)
	if #report.issues >= MAX_ISSUES then
		return
	end
	report.issues[#report.issues + 1] = { kind = kind, path = path, detail = detail }
	report.counts[kind] = (report.counts[kind] or 0) + 1
end
local function fullPath(inst)
	local ok, name = pcall(function()
		return inst:GetFullName()
	end)
	return ok and name or inst.Name
end
local function shown(obj)
	local node = obj
	while node and node ~= playerGui do
		if node:IsA("GuiObject") and node.Visible == false then
			return false
		end
		node = node.Parent
	end
	return true
end
local function interactive(obj)
	if obj:IsA("TextButton") or obj:IsA("ImageButton") or obj:IsA("TextBox") then
		return true
	end
	return obj:IsA("GuiObject") and obj.Active == true
end
local function clippedBy(obj)
	local parent = obj.Parent
	while parent and parent ~= playerGui do
		if parent:IsA("GuiObject") and parent.ClipsDescendants == true and not parent:IsA("ScrollingFrame") then
			local px, py = parent.AbsolutePosition.X, parent.AbsolutePosition.Y
			local pw, ph = parent.AbsoluteSize.X, parent.AbsoluteSize.Y
			if obj.AbsolutePosition.X < px - 1 or obj.AbsolutePosition.Y < py - 1
				or obj.AbsolutePosition.X + obj.AbsoluteSize.X > px + pw + 1
				or obj.AbsolutePosition.Y + obj.AbsoluteSize.Y > py + ph + 1 then
				return parent
			end
		end
		parent = parent.Parent
	end
	return nil
end
if not playerGui then
	return HttpService:JSONEncode({ error = "No PlayerGui here. Run this in the Client datamodel during a playtest." })
end
for _, gui in ipairs(playerGui:GetChildren()) do
	if gui:IsA("ScreenGui") and gui.Enabled and BUILT_IN[gui.Name] then
		report.skipped[#report.skipped + 1] = gui.Name
	elseif gui:IsA("ScreenGui") and gui.Enabled then
		report.screenGuis = report.screenGuis + 1
		local insets = gui.ScreenInsets
		local ignoresNotch = insets == Enum.ScreenInsets.None and gui.IgnoreGuiInset == false
		local siblings = {}
		for _, obj in ipairs(gui:GetDescendants()) do
			if obj:IsA("GuiObject") and shown(obj) then
				local x, y = obj.AbsolutePosition.X, obj.AbsolutePosition.Y
				local w, h = obj.AbsoluteSize.X, obj.AbsoluteSize.Y
				if w > 0 and h > 0 then
					report.measured = report.measured + 1
					local path = fullPath(obj)
					if x + w <= 0 or y + h <= 0 or x >= viewport.X or y >= viewport.Y then
						note("offscreen", path, string.format("at %d,%d size %dx%d is outside the %dx%d viewport", x, y, w, h, viewport.X, viewport.Y))
					elseif (interactive(obj) or obj:IsA("TextLabel")) and (x < -2 or y < -2 or x + w > viewport.X + 2 or y + h > viewport.Y + 2) then
						note("past-edge", path, string.format("extends to %d,%d from %d,%d, past the %dx%d viewport", x + w, y + h, x, y, viewport.X, viewport.Y))
					end
					local clip = clippedBy(obj)
					if clip then
						note("clipped", path, "cut off by " .. fullPath(clip))
					end
					if interactive(obj) and (w < MIN_TOUCH or h < MIN_TOUCH) then
						note("small-target", path, string.format("%dx%d is under the %dx%d touch minimum", w, h, MIN_TOUCH, MIN_TOUCH))
					end
					if obj:IsA("ScrollingFrame") and obj.AbsoluteCanvasSize.Y > h + 2 and obj.ScrollingEnabled == false then
						note("unscrollable", path, string.format("content is %d tall in a %d frame and ScrollingEnabled is false", obj.AbsoluteCanvasSize.Y, h))
					end
					if (obj:IsA("TextLabel") or obj:IsA("TextButton") or obj:IsA("TextBox")) and obj.Text ~= "" then
						local text = obj.Text
						if obj.TextBounds.Y > h + 2 and obj.TextWrapped == true then
							note("text-clipped", path, string.format("%d characters do not fit in %d px of height", #text, h))
						elseif obj.TextBounds.X > w + 2 and obj.TextWrapped == false then
							note("text-truncated", path, string.format("needs %d px of width in %d px", obj.TextBounds.X, w))
						end
						if obj.TextSize < MIN_TEXT and #text > 2 then
							note("tiny-text", path, string.format("TextSize %d", obj.TextSize))
						end
						if x < inset.Y and ignoresNotch and obj.TextYAlignment == Enum.TextYAlignment.Top then
							note("unsafe-top", path, "under the topbar with ScreenInsets = None")
						end
					end
					if interactive(obj) then
						local row = siblings[obj.Parent]
						if not row then
							row = {}
							siblings[obj.Parent] = row
						end
						row[#row + 1] = { path = path, x = x, y = y, w = w, h = h }
					end
					local udim = obj.Size
					if (udim.X.Scale == 0 and udim.X.Offset >= 200) or (udim.Y.Scale == 0 and udim.Y.Offset >= 200) then
						note("fixed-size", path, string.format("Size %s uses offsets for a large dimension", tostring(udim)))
					end
				end
			end
		end
		for _, row in pairs(siblings) do
			for i = 1, #row do
				for j = i + 1, #row do
					local a, b = row[i], row[j]
					local overlapX = math.min(a.x + a.w, b.x + b.w) - math.max(a.x, b.x)
					local overlapY = math.min(a.y + a.h, b.y + b.h) - math.max(a.y, b.y)
					if overlapX > 2 and overlapY > 2 then
						local smaller = math.min(a.w * a.h, b.w * b.h)
						if smaller > 0 and (overlapX * overlapY) / smaller > 0.3 then
							note("overlap", a.path, "interactive area overlaps " .. b.path)
						end
					end
				end
			end
		end
	end
end
return HttpService:JSONEncode(report)`;

/** Interaction probes the pass runs after the layout is clean, on the live client. */
export const DEVICE_INTERACTION_CHECKS = `Interaction checks, in this order, on the running client:
- user_mouse_input takes an ordered actions list: { action = "mouseButtonClick", mouse_button = "left", instance_path = "LocalPlayer.PlayerGui.Shop.Buy" } taps the control itself, so no coordinates are guessed. A control that does nothing, or that fires twice, is a defect. Use x/y only when the target genuinely has no name.
- Scroll the main list with scrollUp/scrollDown and check the bottom of the content is reachable, and that the page behind it does not scroll instead.
- user_keyboard_input with { action = "textInput", text = "...", instance_path = ... } types a long value into the main field: it must not clip, the caret must stay visible, and the submit button must stay on screen. Escape then closes the top layer without leaving anything stuck open.
- Where the project supports gamepad: move focus with key presses and confirm a visible focus ring, and that focus never lands on an invisible or disabled control.
- Use the available direct Studio tools for each check; report only the interactions and captures actually performed.`;

function matrixTable(): string {
  return DEVICE_MATRIX.map(
    (d) => `- ${d.id} — ${d.label} (${d.form}, ${d.orientation}, density ${d.density})${d.core ? "" : " [optional]"}: ${d.why}`,
  ).join("\n");
}

/** The always-cheap line for every interface turn: points at the pack instead of paying for it. */
export function devicePassHint(): string {
  return "For a full device pass (all phone, tablet, desktop and console sizes, driven through Studio's device simulator with measurements and captures), load_skill sf-device-pass before you start and follow it exactly.";
}

/** Everything a device pass needs, in the order it has to happen. */
export function devicePassBlock(): string {
  return `Full device pass — the only way an interface is allowed to be called finished

What the pass is
A device pass runs the real interface at every target screen size, measures it, looks at it, fixes what is wrong, and re-measures. Scripts without errors prove nothing. A size is verified only when the audit ran at that viewport and a capture of it was taken (or the user confirms they saw it). Never report a size as checked otherwise.

Target matrix
${matrixTable()}

Driving Studio's device simulator
- StudioDeviceSimulatorService is scriptable: SetResolutionAsync(width, height), SetPixelDensityAsync(density), SetOrientationAsync(Enum.ScreenOrientation.Portrait or LandscapeLeft), SetDeviceAsync(presetId), GetDeviceListAsync(), GetDeviceAsync(), GetResolutionAsync(), ConfigurationChanged.
- These are plugin-security methods and Studio must be connected. If the call returns a "not available" or permission message, the app cannot drive the simulator on this Studio build: say so, then ask the user once (ask_user with the profile labels) to set the device by hand — ${MANUAL_EMULATOR_STEPS} — and continue the pass. Do not fake a size.
- Verified behaviour: SetDeviceAsync switches to a Studio preset, CreateDeviceAsync plus SetDeviceAsync creates a size Studio does not ship, and a created device is how 4K, 2560×1440 and the 360×640 floor are reached. SetOrientationAsync only works while a phone or tablet device is active; on desktop and console it errors and the switch still counts as done, so never retry it there.
- screen_capture needs a capture_id of its own for each shot (ScreenCapture_1, ScreenCapture_2, …) and returns the viewport as an image. Take one per profile, after the audit, so what you looked at is the code path that was measured. To capture from a specific angle, supply camera_position and look_at_position together as [x, y, z]; otherwise omit both and capture the current viewport.
- Read the state first, and put it back when the pass ends, so the user's Studio is not left emulating a phone:

Read the simulator and its presets (Edit datamodel):
\`\`\`lua
${DEVICE_DISCOVERY_LUAU}
\`\`\`

Set one profile (Edit datamodel; this is the phone-tall entry of the matrix, swap the values for the profile you are on):
\`\`\`lua
${deviceApplyLuau(findDevice("phone-tall") as DeviceProfile)}
\`\`\`

Put Studio back (Edit datamodel; fill in the device id and orientation the discovery reported, and always run this before you report):
\`\`\`lua
${DEVICE_RESET_LUAU}
\`\`\`

Measuring the interface (Client datamodel, during a playtest)
Run this once per device, right after the device is set. It reports off-screen and past-edge elements, clipping, touch targets under 44x44, unscrollable overflow, clipped or truncated text, tiny text, topbar/notch collisions, fixed-offset sizing and overlapping interactive areas, each with the instance path.
\`\`\`lua
${DEVICE_AUDIT_LUAU}
\`\`\`

Verified ordering facts (learned from the live simulator, do not relearn them the hard way)
- StudioDeviceSimulatorService answers from the Edit datamodel and from the running Client, so a device can be switched while a playtest is running. The Edit datamodel itself is not available while Studio is in Play mode, so anything that must run in Edit (the reset, for example) happens after the playtest stops.
- Resolution and density take effect on the running client immediately. Orientation is applied when the playtest starts, so a mid-play switch to a landscape profile can keep the old orientation.
- The audit reports the viewport it actually measured. Compare that number with the profile: if it does not match (usually orientation), stop the playtest, set the device, start the playtest again, and re-audit. A capture is only evidence for the viewport the audit reported.
- screen_capture returns the Studio viewport as an image and needs its own capture_id each time (ScreenCapture_1, ScreenCapture_2, …). Supply camera_position and look_at_position together or omit both; a half-specified camera is rejected by Studio.
- When no device is active, every simulator getter throws ("no device is active"). The discovery snippet reports this as device "none" and active false; treat it as the state to restore when the pass ends.
- Roblox's own PlayerGui screens (TouchGui, PlayerList, Chat) are skipped by the audit and listed under "skipped": they are not the project's UI.

The order of work
1. get_studio_state to confirm Studio is connected and what play state it is in. Start a playtest with start_stop_play if none is running; the audit needs a Client datamodel.
2. Read the simulator once (snippet above) and keep the reported device, density and orientation: the reset needs them.
3. For each core profile, in order:
   a. Set the device (snippet above). If that is impossible, ask the user once and wait.
   b. Run the audit in the Client datamodel and read the issue list; do not paste it back at the user.
   c. Take a screen_capture with a fresh capture_id (ScreenCapture_1, _2, …) and look at it. Compare it with the issue list: a defect the audit cannot measure (ugly spacing, misalignment, a weak hierarchy) is still a defect.
   d. Fix the smallest set of properties that clears the real defects (multi_edit for scripts, execute_luau for instances). Never fix a cramped phone layout by shrinking text below 12 px, and never hide a feature on mobile to make the audit pass unless the design says so.
   e. Re-run the audit for that device. Clear, or explained, before you move on.
4. After the sizes are clean, run the interaction checks on the live client, then repeat on at least the smallest phone and the laptop size.
5. Stop the playtest, then reset the simulator (the reset only runs in Edit), then report.

${DEVICE_INTERACTION_CHECKS}

The report
A short table, one row per profile: profile, viewport the audit actually measured, what the capture showed, defects found, what you changed, and whether it is verified or unverified. Then a list of anything still wrong, anything you could not test (no gamepad, no console access, simulator unavailable), and the one-line rollback for each script you changed. Never write "looks good on all devices" without that table.`;
}

/** The pack body, so Skills can show exactly what the model receives. */
export function devicePassPackBody(): string {
  return devicePassBlock();
}

/** Matches requests that should pay for the full pass instead of a normal interface turn. */
export const DEVICE_PASS_TRIGGERS =
  /\b(devices?|device ?pass|simulators?|emulators?|emulate|responsive|breakpoints?|screen ?sizes?|viewports?|phones?|mobile|tablets?|ipads?|iphones?|android|consoles?|xbox|playstation|portrait|landscape|notches?|safe ?areas?|touch|4k|1080p|1440p|resolutions?)\b/i;

export function wantsDevicePass(latestUserText: string | null | undefined, recentUserTexts: Array<string | null | undefined> = []): boolean {
  if (typeof latestUserText !== "string") return false;
  const text = latestUserText.trim();
  if (!text) return false;
  if (DEVICE_PASS_TRIGGERS.test(text)) return true;
  // "do a pass on it" / "check it everywhere" continue the device work from the turn before.
  if (text.length <= 80 && /\b(pass|everywhere|all (of )?(them|sizes|devices)|each one|keep going)\b/i.test(text)) {
    return recentUserTexts.some((t) => typeof t === "string" && DEVICE_PASS_TRIGGERS.test(t));
  }
  return false;
}

/** The prompt a person sends when they want the pass run on what they are looking at. */
export function devicePassRequest(focus: string): string {
  const trimmed = focus.trim();
  return `Run a full device pass on ${trimmed || "the interface we have been working on"}.

Cover ${CORE_DEVICES.length} profiles through Studio's device simulator: ${CORE_DEVICES.map((d) => `${d.label}`).join(", ")}.
For each one: set the device, run the layout audit in the client, take a capture and actually look at it, fix what is wrong, then re-audit that size before moving on. Then run the interaction checks and repeat on the smallest phone and the laptop size.
Finish with the per-profile table: what you measured, what the capture showed, what you changed, and what is still unverified. Put Studio's device simulator back when you are done.`;
}
