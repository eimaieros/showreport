"""Packets built by other people's code, for test/protocol.test.ts.

    pip install sacn==1.11.0 stupidArtnet==1.6.0
    python test/fixtures/make.py > test/fixtures/packets.json

Checking the parser only against this project's own builder would prove that
the two agree, not that either is right.
"""

import json

from sacn.messages.data_packet import DataPacket
from sacn.messages.universe_discovery import UniverseDiscoveryPacket
from stupidArtnet import StupidArtnet

CID = tuple(range(1, 17))
LEVELS = tuple((i * 7) % 256 for i in range(512))

data = DataPacket(CID, "FOH desk", 300, LEVELS, priority=120, sequence=41)
goodbye = DataPacket(CID, "FOH desk", 300, LEVELS, priority=120, sequence=42, streamTerminated=True)
preview = DataPacket(CID, "FOH desk", 300, LEVELS, priority=120, sequence=43, previewData=True)
discovery = UniverseDiscoveryPacket(CID, "FOH desk", (1, 2, 300))

artnet = StupidArtnet("127.0.0.1", 0x0123, 512, 30, True, False)
artnet.set(bytearray(LEVELS))

print(json.dumps({
    "sacn_data": bytes(data.getBytes()).hex(),
    "sacn_goodbye": bytes(goodbye.getBytes()).hex(),
    "sacn_preview": bytes(preview.getBytes()).hex(),
    "sacn_discovery": bytes(discovery.getBytes()).hex(),
    "artnet_dmx": (bytes(artnet.packet_header) + bytes(artnet.buffer)).hex(),
}, indent=1))
