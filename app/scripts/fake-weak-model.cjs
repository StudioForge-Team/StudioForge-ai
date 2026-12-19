/**
 * A deliberately incompetent model.
 *
 * Each entry is a raw tool call a weak free model really produces: the wrong tool name, an
 * argument under a different name, a fenced code block, deprecated Luau, or server-illegal code.
 * The harness feeds these through the real parse -> repair -> preflight -> Studio path.
 */
module.exports = {
  request: "Make a coin that spins, gives 10 coins on touch, and saves the total in a leaderboard.",
  scenarios: [
    {
      label: "wrong tool name + fenced Luau + deprecated globals",
      rawName: "run_luau",
      rawArguments: JSON.stringify({
        luau: "```lua\nlocal coin = game.Workspace.Coin\ncoin.Touched:connect(function(hit)\n    wait(0.5)\nend)\n```",
        mode: "Edit",
      }),
      expect: "accepted",
    },
    {
      label: "CFrame assigned to Position with a trailing comment",
      rawName: "execute_luau",
      rawArguments: JSON.stringify({
        luau: "```lua\nlocal part = workspace:WaitForChild(\"Coin\")\npart.Position = CFrame.new(0, 5, 0) -- move it\npart.Anchored = true\n```",
        mode: "edit",
      }),
      expect: "accepted",
    },
    {
      label: "wrong edit path and edits serialized as a JSON string",
      rawName: "edit_script",
      rawArguments: JSON.stringify({
        path: "game.ServerScriptService.CoinService",
        class_name: "Script",
        changes: JSON.stringify([{ oldString: "", newString: "local part = script.Parent\npart.Position = CFrame.new(0, 5, 0)\npart.Anchored = true" }]),
      }),
      expect: "accepted",
    },
    {
      label: "server script reads Players.LocalPlayer",
      rawName: "multi_edit",
      rawArguments: JSON.stringify({
        file_path: "game.ServerScriptService.Bad",
        edits: [{ old_string: "", new_string: "local player = game.Players.LocalPlayer\nprint(player.Name)" }],
        className: "Script",
      }),
      expect: "refused",
    },
    {
      label: "Luau with a missing end",
      rawName: "execute_luau",
      rawArguments: JSON.stringify({
        code: "local function giveCoins(player)\n    if player then\n        print(\"give\")\nend",
        datamodel_type: "Edit",
      }),
      expect: "refused",
    },
    {
      label: "DataStore call in a LocalScript",
      rawName: "multi_edit",
      rawArguments: JSON.stringify({
        file_path: "game.StarterPlayer.StarterPlayerScripts.Save",
        edits: [{ old_string: "", new_string: "local store = game:GetService(\"DataStoreService\"):GetDataStore(\"Saves\")\nprint(store)" }],
        className: "LocalScript",
        datamodel_type: "Edit",
      }),
      expect: "refused",
    },
    {
      label: "extra end at EOF is repaired",
      rawName: "execute_luau",
      rawArguments: JSON.stringify({ code: "print(1)\nend", datamodel_type: "Edit" }),
      expect: "accepted",
    },
    {
      label: "statement if/else plus a missing function end is repaired",
      rawName: "execute_luau",
      rawArguments: JSON.stringify({
        code: "local function f()\n    if true then\n        print(1)\n    else\n        print(2)\n    end",
        datamodel_type: "Edit",
      }),
      expect: "accepted",
    },
    {
      label: "partial edit adds Players.LocalPlayer to a server Script",
      rawName: "multi_edit",
      rawArguments: JSON.stringify({
        file_path: "game.ServerScriptService.Bad",
        className: "Script",
        edits: [{ old_string: "print(\"old\")", new_string: "local player = game.Players.LocalPlayer\nprint(player.Name)" }],
      }),
      expect: "refused",
    },
    {
      label: "partial edit adds a DataStore call to a LocalScript",
      rawName: "multi_edit",
      rawArguments: JSON.stringify({
        file_path: "game.StarterPlayer.StarterPlayerScripts.Save",
        className: "LocalScript",
        edits: [{ old_string: "local store = nil", new_string: "local store = game:GetService(\"DataStoreService\"):GetDataStore(\"Saves\")" }],
      }),
      expect: "refused",
    },
    {
      label: "sample GUI LocalScript is written unchanged",
      rawName: "multi_edit",
      rawArguments: JSON.stringify({
        file_path: "game.StarterPlayer.StarterPlayerScripts.ClaimGui",
        datamodel_type: "Edit",
        className: "LocalScript",
        edits: [{ old_string: "", new_string: "__GUI_CLIENT__" }],
      }),
      expect: "accepted",
      sample: "gui-button",
      sampleIndex: 0,
    },
    {
      label: "sample GUI server Script is written unchanged",
      rawName: "multi_edit",
      rawArguments: JSON.stringify({
        file_path: "game.ServerScriptService.ClaimService",
        datamodel_type: "Edit",
        className: "Script",
        edits: [{ old_string: "", new_string: "__GUI_SERVER__" }],
      }),
      expect: "accepted",
      sample: "gui-button",
      sampleIndex: 1,
    },
    {
      label: "sample motion loop is written unchanged",
      rawName: "multi_edit",
      rawArguments: JSON.stringify({
        file_path: "game.ServerScriptService.MovingPlatform",
        datamodel_type: "Edit",
        className: "Script",
        edits: [{ old_string: "", new_string: "__MOTION_SAMPLE__" }],
      }),
      expect: "accepted",
      sample: "part-motion",
      sampleIndex: 0,
    },
    {
      label: "sample combat server Script is written unchanged",
      rawName: "multi_edit",
      rawArguments: JSON.stringify({
        file_path: "game.ServerScriptService.Combat",
        datamodel_type: "Edit",
        className: "Script",
        edits: [{ old_string: "", new_string: "__COMBAT_SERVER__" }],
      }),
      expect: "accepted",
      sample: "combat-hit",
      sampleIndex: 0,
    },
    {
      label: "sample combat LocalScript is written unchanged",
      rawName: "multi_edit",
      rawArguments: JSON.stringify({
        file_path: "game.StarterPlayer.StarterPlayerScripts.Combat",
        datamodel_type: "Edit",
        className: "LocalScript",
        edits: [{ old_string: "", new_string: "__COMBAT_CLIENT__" }],
      }),
      expect: "accepted",
      sample: "combat-hit",
      sampleIndex: 1,
    },
    {
      label: "sample DataStore script is written unchanged",
      rawName: "multi_edit",
      rawArguments: JSON.stringify({
        file_path: "game.ServerScriptService.Currency",
        datamodel_type: "Edit",
        className: "Script",
        edits: [{ old_string: "", new_string: "__DATASTORE_SAMPLE__" }],
      }),
      expect: "accepted",
      sample: "datastore-currency",
      sampleIndex: 0,
    },
    {
      label: "sample server-authority script is written unchanged",
      rawName: "multi_edit",
      rawArguments: JSON.stringify({
        file_path: "game.ServerScriptService.Shop",
        datamodel_type: "Edit",
        className: "Script",
        edits: [{ old_string: "", new_string: "__SERVER_SAMPLE__" }],
      }),
      expect: "accepted",
      sample: "server-authority",
      sampleIndex: 0,
    },
  ],
};
