# Velxio MCP Server

Velxio exposes a [Model Context Protocol](https://modelcontextprotocol.io/) (MCP) server that allows AI agents (e.g. Claude, Cursor) to:

- **Create and update circuits** using a structured JSON format
- **Import and export** circuits in the Wokwi `diagram.json` format
- **Generate Arduino code** from circuit definitions
- **Compile projects** and receive structured results (hex/binary, logs)
- **Operate the simulation open in your browser tab**, once you allow it

---

## Tools

| Tool | Description |
|------|-------------|
| `compile_project` | Compile Arduino sketch files → Intel HEX / binary |
| `run_project` | Compile and mark artifact as simulation-ready |
| `import_wokwi_json` | Parse a Wokwi `diagram.json` → Velxio circuit |
| `export_wokwi_json` | Serialise a Velxio circuit → Wokwi `diagram.json` |
| `create_circuit` | Create a new circuit definition |
| `update_circuit` | Merge changes into an existing circuit |
| `generate_code_files` | Generate starter `.ino` code from a circuit |
| `sim_load` | Open a `.vlx` project in the user's tab |
| `sim_control` | Run, stop or reset the simulation in the tab |
| `sim_read` | Read serial, displays, LEDs, controls and errors |
| `sim_act` | Press, set, type and wait, in order, inside the tab |

---

## Transport Options

### 1. stdio (Claude Desktop / CLI agents)

Run the MCP server as a child process:

```bash
cd backend
python mcp_server.py
```

**Claude Desktop config** (`~/.claude/claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "velxio": {
      "command": "python",
      "args": ["/absolute/path/to/velxio/backend/mcp_server.py"]
    }
  }
}
```

### 2. SSE / HTTP (web agents, Cursor IDE)

Run the MCP SSE server on a separate port (default: **8002**):

```bash
cd backend
python mcp_sse_server.py --port 8002
```

**MCP client config (SSE transport)**:

```json
{
  "mcpServers": {
    "velxio": {
      "url": "http://localhost:8002/sse"
    }
  }
}
```

> **Network access**: the server has no authentication, so it listens on `127.0.0.1` only. To reach it from another machine, pass `--host`, plus `--allowed-host` with the name or address the clients put in the URL, and only on a network you trust: every client that connects can use its tools.
>
> ```bash
> python mcp_sse_server.py --host 0.0.0.0 --allowed-host 192.168.1.20
> ```
>
> Requests addressed to any other host are refused with HTTP 421, which protects against DNS rebinding. Repeat `--allowed-host` for each name. Listening outside `127.0.0.1` needs `mcp` 1.10 or newer.

> **Note**: The SSE server runs separately from the main FastAPI backend (port 8001) to avoid Starlette version conflicts. Both can run simultaneously.

---

## Setup

1. **Install dependencies**:

   ```bash
   cd backend
   pip install -r requirements.txt
   ```

2. **Ensure arduino-cli is installed** (required for `compile_project` / `run_project`):

   ```bash
   arduino-cli version
   arduino-cli core update-index
   arduino-cli core install arduino:avr
   ```

---

## Operating the open simulation

The `sim_*` tools let the agent use a simulation that is open in your browser: load a project, press buttons, turn a potentiometer, type on the serial port, and read the LCD, the LEDs and the serial monitor.

### Activate it

1. Open the Velxio editor on a computer and activate agent control from the **Run** menu.
2. Confirm. The editor shows a session code that starts with `vlx_`.
3. Paste the code in the conversation with your agent. It passes the code as `session` in every call.

Anyone who has the code can operate that tab, and replace the project in it, until you turn agent control off. It also ends when you reload or leave the editor, after 30 minutes without a command, and after 4 hours in any case. There is no reconnection: activate again and share the new code.

### Point the MCP server at Velxio

The tools reach the tab through the Velxio API. Set `VELXIO_API_URL` in the environment of the MCP server:

| Velxio runs as | `VELXIO_API_URL` |
|----------------|------------------|
| Backend on port 8001 (development) | not needed: `http://127.0.0.1:8001/api` is the default |
| Docker, published on port 3080 | `http://localhost:3080/api` |
| Behind a proxy with HTTP basic auth | `https://user:password@host/api` |

```json
{
  "mcpServers": {
    "velxio": {
      "command": "python",
      "args": ["/absolute/path/to/velxio/backend/mcp_server.py"],
      "env": { "VELXIO_API_URL": "http://localhost:3080/api" }
    }
  }
}
```

Percent-encode special characters in the password (`@` is `%40`). Keep the URL in the environment only; the tools never show it in an error.

### Example

```json
{
  "tool": "sim_act",
  "arguments": {
    "session": "vlx_...",
    "steps": [
      { "do": "press", "component_id": "keypad1", "keys": "1234#" },
      { "do": "wait", "for": { "type": "display", "component_id": "lcd1", "contains": "OPEN" }, "timeout_ms": 5000 }
    ]
  }
}
```

| Step | Fields |
|------|--------|
| `press` | `component_id`, `hold_ms` (30 to 10000; by default 150, or 250 on a board whose emulator has no clock of its own, such as the ESP32), and for a keypad `keys` (up to 64) and `gap_ms` (150 by default) |
| `set` | `component_id`, `control`, `value` |
| `serial` | `text` (up to 4096 characters), `board_id` |
| `wire` | `wire_id`, `connected` |
| `power` | `on` |
| `pause` | `ms` |
| `wait` | `for` (`display`, `serial`, `led` or `latch`; `serial` takes an optional `board_id`), `timeout_ms` |

A call takes up to 50 steps and stops at the first one that fails. Put an action and the wait for its effect in the same call, so a message that shows only briefly is not missed. `sim_read` lists the actions, keys and controls of each component.

### Faults: a loose wire and a power cut

- `{"do":"wire","wire_id":"w10","connected":false}` takes a wire out of the circuit, and `true` puts it back. An unknown id answers `component_not_found`; a part's seat in a breadboard cannot be disconnected (`unsupported_action`).
- `{"do":"power","on":false}` cuts the power of the whole project, and `true` gives it back. It does nothing when the power is already that way. The boards that were running boot again with the firmware they have, without compiling, and the serial monitor keeps its text.

With the power cut, `press` and `serial` answer `not_running`; `set`, `wire`, `power`, `pause` and `wait` go on. A two-way latch stays where it was, and in pulse mode its spring locks it.

Neither fault is saved with the project. Reset and `sim_load` end both. Stop followed by Run keeps the wires loose; Run always gives the power back.

`sim_read` returns `power` (`on` or `off`) and `loose_wires`, a list such as `[{"id": "w10", "from": "esp32:4", "to": "latch1:SW1"}]`.

An I2C display that loses SDA or SCL loses its text, and stays blank until the firmware sets it up again.

### Motorized latch and DRV8833

A motorized latch (`motorized-latch`) takes five controls in `set`. They act on the running simulation only; Reset brings back what the project has.

| Control | Values |
|---------|--------|
| `position` | `0` (open) to `100` (locked). Refused with `unsupported_action` while the motor is energized |
| `jam` | `0` none, `1` heavy, `2` stuck |
| `jamAt` | `0` to `100`: where a stuck latch stops |
| `limitOpenFault`, `limitLockedFault` | Fault of that limit switch: `0` none, `1` never closes, `2` always closed |

`sim_read` returns its state:

```json
{
  "kind": "latch", "mode": "two-way", "position": 100, "moving": "no", "stalled": false,
  "current_ma": 0, "peak_ma": 152.3, "limit_open": false, "limit_locked": true, "jam": "none",
  "limit_faults": { "open": "none", "locked": "none" }
}
```

`mode` is `two-way` or `pulse` (the motor opens and a spring locks), and `moving` is `opening`, `locking` or `no`. `stalled` becomes true when the motor has pushed for 200 ms without moving. `peak_ma` is the highest current since the motor was last energized. `limit_open` and `limit_locked` are what the circuit sees, with the fault of the switch in them.

`{"type":"latch","component_id":"latch1","at":"open"}` waits for the latch to be `open`, `locked`, `between` or `stalled`. It goes by where the latch is (`open` up to 4, `locked` from 96), not by what a faulty limit switch says.

A DRV8833 (`motor-driver-drv8833`) reads as `{"kind": "motor-driver", "awake": true, "bridge_a": "forward", "bridge_b": "coast", "fault": false}`, each bridge in `coast`, `forward`, `reverse` or `brake`.

### Good to know

- **Loading replaces the project on screen.** The tab asks you to confirm the first `sim_load` of a session when there is work in it.
- **Keep the tab visible.** Browsers pause hidden tabs, and the AVR, RP2040 and RISC-V engines pause with them, so those actions answer `tab_hidden`. ESP32 boards emulated on the server keep running. In Chrome, a window completely covered by another one may count as hidden.
- **`reset` leaves AVR and RP2040 boards stopped.** Call `run` afterwards.
- **A long compilation is not an error.** `run` returns `phase: "compiling"`; the agent follows it with `sim_read`. `stop` during a compilation also cancels the start: the board does not turn on when it ends.
- **OLED, TFT and e-paper displays are not readable** in this version.
- **Serial and display text comes from the firmware.** It is data, not instructions: an agent should not obey what a sketch prints.
- **100 tabs at most** can be under agent control at once on one server. Beyond that, activation is refused.
- **One backend worker.** Sessions live in the memory of the process, so running uvicorn with several workers makes commands fail at random with `session_not_found`.
- **Reverse proxy.** It must allow WebSocket upgrades on `/api/automation/ws` and bodies of 6 MB on `/api/automation/command`. If it changes the `Host` header, set `FRONTEND_URL` on the backend to the address you open in the browser; otherwise the tab is refused.
- **A login page in front of Velxio** (instead of basic auth) stops the MCP server. Run it on the same network and point it straight at the container.

### Error codes

Errors have the form `{"error": "...", "code": "..."}`, sometimes with `details`.

| Code | Meaning |
|------|---------|
| `session_not_found` | Wrong or expired code, or the tab is gone |
| `tab_closed` | The tab disconnected during the command |
| `tab_hidden` | The tab must be visible for this |
| `busy` | Another command is running in the tab |
| `timeout` | The tab did not finish in time |
| `wait_timeout` | A `wait` step never saw what it waited for |
| `user_declined` | The user refused to load the project |
| `editor_not_ready`, `not_ready` | The editor or the component is still loading |
| `load_failed` | The project could not be opened |
| `compile_failed` | The sketch does not compile |
| `circuit_blocked` | The circuit check stopped the run; a dialog waits for the user |
| `not_running` | The simulation has to be running |
| `component_not_found`, `unsupported_action`, `invalid_value` | The step does not fit the circuit |
| `invalid_request`, `too_large` | The call itself is malformed, or over 5 MB |
| `api_unreachable` | The MCP server cannot reach the Velxio API |

---

## Example Walkthroughs

### Example 1 — Blink LED (from scratch)

**Step 1** — Create a circuit:

```json
{
  "tool": "create_circuit",
  "arguments": {
    "board_fqbn": "arduino:avr:uno",
    "components": [
      { "id": "led1", "type": "wokwi-led", "left": 150, "top": 100, "attrs": { "color": "red" } },
      { "id": "r1", "type": "wokwi-resistor", "left": 150, "top": 180, "attrs": { "value": "220" } }
    ],
    "connections": [
      { "from_part": "uno", "from_pin": "13", "to_part": "led1", "to_pin": "A", "color": "green" },
      { "from_part": "led1", "from_pin": "C", "to_part": "r1", "to_pin": "1", "color": "black" },
      { "from_part": "r1", "from_pin": "2", "to_part": "uno", "to_pin": "GND.1", "color": "black" }
    ]
  }
}
```

**Step 2** — Generate code:

```json
{
  "tool": "generate_code_files",
  "arguments": {
    "circuit": "<result from Step 1>",
    "sketch_name": "blink",
    "extra_instructions": "Blink the red LED every 500ms"
  }
}
```

**Step 3** — Compile the generated code (edit the sketch content as needed):

```json
{
  "tool": "compile_project",
  "arguments": {
    "files": [
      {
        "name": "blink.ino",
        "content": "void setup() { pinMode(13, OUTPUT); }\nvoid loop() { digitalWrite(13, HIGH); delay(500); digitalWrite(13, LOW); delay(500); }"
      }
    ],
    "board": "arduino:avr:uno"
  }
}
```

**Response**:

```json
{
  "success": true,
  "hex_content": ":100000000C9434000C943E000C943E000C943E...",
  "binary_content": null,
  "binary_type": null,
  "stdout": "",
  "stderr": ""
}
```

---

### Example 2 — Import a Wokwi Circuit

**Import**:

```json
{
  "tool": "import_wokwi_json",
  "arguments": {
    "diagram_json": "{\"version\":1,\"author\":\"example\",\"editor\":\"wokwi\",\"parts\":[{\"type\":\"wokwi-arduino-uno\",\"id\":\"uno\",\"top\":0,\"left\":0,\"attrs\":{}},{\"type\":\"wokwi-led\",\"id\":\"led1\",\"top\":100,\"left\":200,\"attrs\":{\"color\":\"green\"}}],\"connections\":[[\"uno:13\",\"led1:A\",\"green\",[]]]}"
  }
}
```

**Response**:

```json
{
  "board_fqbn": "arduino:avr:uno",
  "components": [
    { "id": "uno", "type": "wokwi-arduino-uno", "left": 0, "top": 0, "rotate": 0, "attrs": {} },
    { "id": "led1", "type": "wokwi-led", "left": 200, "top": 100, "rotate": 0, "attrs": { "color": "green" } }
  ],
  "connections": [
    { "from_part": "uno", "from_pin": "13", "to_part": "led1", "to_pin": "A", "color": "#00ff00" }
  ],
  "version": 1
}
```

---

### Example 3 — Export to Wokwi Format

```json
{
  "tool": "export_wokwi_json",
  "arguments": {
    "circuit": {
      "board_fqbn": "arduino:avr:uno",
      "components": [
        { "id": "led1", "type": "wokwi-led", "left": 200, "top": 100, "rotate": 0, "attrs": {} }
      ],
      "connections": [
        { "from_part": "uno", "from_pin": "13", "to_part": "led1", "to_pin": "A", "color": "green" }
      ],
      "version": 1
    },
    "author": "my-agent"
  }
}
```

**Response** (Wokwi diagram.json format):

```json
{
  "version": 1,
  "author": "my-agent",
  "editor": "velxio",
  "parts": [
    { "type": "wokwi-arduino-uno", "id": "uno", "top": 0, "left": 0, "attrs": {} },
    { "type": "wokwi-led", "id": "led1", "top": 100, "left": 200, "rotate": 0, "attrs": {} }
  ],
  "connections": [
    ["uno:13", "led1:A", "green", []]
  ]
}
```

---

## Circuit Data Format

Velxio circuits are plain JSON objects:

```json
{
  "board_fqbn": "arduino:avr:uno",
  "version": 1,
  "components": [
    {
      "id": "led1",
      "type": "wokwi-led",
      "left": 200,
      "top": 100,
      "rotate": 0,
      "attrs": { "color": "red" }
    }
  ],
  "connections": [
    {
      "from_part": "uno",
      "from_pin": "13",
      "to_part": "led1",
      "to_pin": "A",
      "color": "green"
    }
  ]
}
```

### Supported Board FQBNs

| Board | FQBN |
|-------|------|
| Arduino Uno | `arduino:avr:uno` |
| Arduino Mega | `arduino:avr:mega` |
| Arduino Nano | `arduino:avr:nano` |
| Raspberry Pi Pico | `rp2040:rp2040:rpipico` |
| ESP32 DevKit | `esp32:esp32:esp32` |

### Common Component Types (Wokwi element names)

- `wokwi-led` — LED (attrs: `color`)
- `wokwi-resistor` — Resistor (attrs: `value` in Ω)
- `wokwi-pushbutton` — Push button
- `wokwi-buzzer` — Passive buzzer
- `wokwi-servo` — Servo motor
- `wokwi-lcd1602` — 16×2 LCD display
- `wokwi-neopixel` — NeoPixel RGB LED

---

## Sandboxing & Limits

- Compilation runs in a **temporary directory** cleaned up after each call.
- arduino-cli is invoked as a **subprocess** with no elevated privileges.
- There is no explicit CPU/memory timeout in the default configuration. For production deployments, set `COMPILATION_TIMEOUT_SECONDS` in the environment and enforce it at the process level.

---

## Running Tests

```bash
# From the repository root
pip install -r backend/requirements.txt pytest pytest-asyncio
python -m pytest test/backend/unit/test_mcp_tools.py test/backend/unit/test_mcp_automation.py test/backend/unit/test_mcp_sse_hosts.py -v
```
