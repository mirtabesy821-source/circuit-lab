"""Check the board's last AI circuit diagnostic, or use --run to request a new one."""

import argparse
import re
import sys
import time

import serial


REPORT = re.compile(
    rb"XWDGEN (?:IDLE|RUNNING|REJECTED|FAIL reason=(?:cloud|no_proposal|"
    rb"invalid_proposal|memory|request_failed)|(?:PASS|FAIL) parts=\d+ cells=\d+ "
    rb"switches=\d+ lamps=\d+ wires=\d+ closed=-?\d+ open=-?\d+ without1=-?\d+ without2=-?\d+)"
)
VA_REPORT = re.compile(
    rb"XWDVA (?:IDLE|RUNNING|REJECTED|FAIL src=(?:lesson|cloud) reason=(?:cloud|no_proposal|"
    rb"invalid_proposal|memory|request_failed|parts)|(?:PASS|FAIL) src=(?:lesson|cloud) parts=\d+ "
    rb"wires=\d+ mV20=\d+ mA20=\d+ mOhm20=\d+ mV80=\d+ mA80=\d+ mOhm80=\d+ "
    rb"open_mV=\d+ open_mA=\d+)"
)
PHOTO_REPORT = re.compile(rb"XWDPHOTO (?:IDLE|RUNNING|REJECTED|PASS|FAIL)")
ASR_REPORT = re.compile(rb"XWDASR (?:IDLE|RUNNING|REJECTED|PASS|FAIL)")


def exchange(port, command, pattern=REPORT):
    port.write(command + b"\n")
    deadline = time.monotonic() + 5
    partial = bytearray()
    while time.monotonic() < deadline:
        partial.extend(port.read(min(port.in_waiting or 1, 4096)))
        while b"\n" in partial:
            end = partial.index(b"\n")
            line = bytes(partial[:end]).rstrip(b"\r")
            del partial[:end + 1]
            match = pattern.fullmatch(line)
            if match:
                return match.group().decode("ascii")
        if len(partial) > 8192:
            raise ValueError("Board returned an oversized serial line")
    raise TimeoutError("No diagnostic status received from the board")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("port", help="USB serial port, e.g. COM9")
    topic = parser.add_mutually_exclusive_group()
    topic.add_argument("--measurement", action="store_true", help="Check the voltmeter–ammeter resistance lesson")
    topic.add_argument("--photo-fixture", action="store_true", help="Read a built-in textbook image using the cloud vision API")
    topic.add_argument("--speech-fixture", action="store_true", help="Transcribe a fixed synthetic Mandarin clip using the board's speech API")
    parser.add_argument("--run", action="store_true", help="Run the selected diagnostic; the default parallel circuit uses the cloud")
    args = parser.parse_args()
    port = serial.Serial(port=None, baudrate=115200, timeout=0.2, write_timeout=1)
    port.dtr = port.rts = False
    port.port = args.port
    with port:
        port.reset_input_buffer()
        prefix = b"XWDVA" if args.measurement else b"XWDGEN"
        pattern = VA_REPORT if args.measurement else REPORT
        if args.photo_fixture:
            prefix, pattern = b"XWDPHOTO", PHOTO_REPORT
        if args.speech_fixture:
            prefix, pattern = b"XWDASR", ASR_REPORT
        running = prefix.decode() + " RUNNING"
        report = exchange(port, prefix + b"STATE1", pattern)
        if args.run and report != running:
            report = exchange(port, prefix + b"TEST1", pattern)
        deadline = time.monotonic() + 240
        while args.run and report == running:
            if time.monotonic() >= deadline:
                raise TimeoutError("Generation is still running. Query the status again without --run.")
            time.sleep(1)
            report = exchange(port, prefix + b"STATE1", pattern)
    print(report)
    return int(report.split()[1] in ("FAIL", "REJECTED"))


if __name__ == "__main__":
    sys.exit(main())
