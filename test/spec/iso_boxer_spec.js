var ISOBoxer = require('../../dist/iso_boxer.js'),
    fs = require('fs');

function loadParsedFixture(file) {
  var arrayBuffer = new Uint8Array(fs.readFileSync(file)).buffer;
  return ISOBoxer.parseBuffer(arrayBuffer);
}

describe('ISOBoxer', function() {
  it('should parse a buffer', function() {
    // Sample 'ftyp' box (20 bytes)
    var arrayBuffer = new Uint8Array([ 0x00, 0x00, 0x00, 0x14, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x00, 0x01, 0x69, 0x73, 0x6f, 0x6d ]).buffer;
    var parsedFile = ISOBoxer.parseBuffer(arrayBuffer);
    var box = parsedFile.boxes[0];
    
    expect(parsedFile.boxes.length).toEqual(1);
    expect(box.type).toEqual('ftyp');
    expect(box.size).toEqual(20);
    expect(box.major_brand).toEqual('isom');
    expect(box.minor_version).toEqual(1);
    expect(box.compatible_brands).toEqual(['isom']);
  });

  it('should convert a simple dataView to a string', function() {
    var arrayBuffer = new Uint8Array([0x74, 0x65, 0x73, 0x74, 0x20, 0x73, 0x74, 0x72, 0x69, 0x6e, 0x67]).buffer;
    var dataView = new DataView(arrayBuffer);
    expect(ISOBoxer.Utils.dataViewToString(dataView)).toEqual('test string');
  });

  it('should allow adding additional box processors', function() {
    var emptyFunction = function() { };
    var parsedFile = loadParsedFixture('./test/fixtures/captions.mp4');
    var box = parsedFile.boxes[0];
    ISOBoxer.addBoxProcessor('xxxx', emptyFunction);
    expect(box._boxProcessors['xxxx']).toEqual(emptyFunction);
  });

  describe('when parsing an incomplete buffer', function() {
    it('should mark the incomplete box and root object as incomplete', function() {
      var parsedFile = loadParsedFixture('./test/fixtures/spliced_1500.m4v');
      expect(parsedFile._incomplete).toEqual(true);
      expect(parsedFile.boxes.length).toEqual(5);
      expect(parsedFile.boxes[parsedFile.boxes.length - 1]._incomplete).toEqual(true);
    });

    it('should not mark complete boxes as incomplete', function() {
      var parsedFile = loadParsedFixture('./test/fixtures/spliced_1500.m4v');
      for (var i = 0; i < parsedFile.boxes.length - 1; i++) {
        expect(parsedFile.boxes[i]._incomplete).toEqual(undefined);
      }
    });

    it('should reject boxes that are cut in the header and set incomplete on the root', function() {
      var parsedFile = loadParsedFixture('./test/fixtures/spliced_34.m4v');
      expect(parsedFile._incomplete).toEqual(true);
      expect(parsedFile.boxes.length).toEqual(1);
    });

    it('should not parse boxes nested inside incomplete boxes', function() {
      var parsedFile = loadParsedFixture('./test/fixtures/spliced_251.m4v');
      expect(parsedFile._incomplete).toEqual(true);
      expect(parsedFile.boxes.length).toEqual(2);
      expect(parsedFile.boxes[1].boxes).toEqual(undefined);
      expect(parsedFile.fetch('trak')).toEqual(undefined);
    });
  });

  describe('when parsing a box with an entry count that exceeds its size', function() {
    function uint32(value) {
      return [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
    }

    function fullBox(type, flags, payload) {
      var typeBytes = type.split('').map(function(c) { return c.charCodeAt(0); });
      var bytes = uint32(12 + payload.length).concat(typeBytes, uint32(flags), payload);
      return new Uint8Array(bytes).buffer;
    }

    // A trun box without per-sample fields, followed by an mdat box
    function segment(sampleCount, mdatPayloadSize) {
      var trun = new Uint8Array(fullBox('trun', 0, uint32(sampleCount)));
      var mdat = new Uint8Array(8 + mdatPayloadSize);
      mdat.set(uint32(mdat.length).concat([0x6d, 0x64, 0x61, 0x74]));
      var bytes = new Uint8Array(trun.length + mdat.length);
      bytes.set(trun);
      bytes.set(mdat, trun.length);
      return bytes.buffer;
    }

    it('should reject a trun box without per-sample fields and a huge sample_count', function() {
      // No per-sample flags are set, so the samples do not occupy any bytes in the box
      var trun = fullBox('trun', 0, uint32(0xffffffff));
      expect(function() { ISOBoxer.parseBuffer(trun); }).toThrow();
    });

    it('should parse a trun box without per-sample fields', function() {
      var parsedFile = ISOBoxer.parseBuffer(segment(1000, 1000));
      var box = parsedFile.boxes[0];
      expect(box.sample_count).toEqual(1000);
      expect(box.samples.length).toEqual(1000);
      expect(box.samples[999]).toEqual({});
      expect(parsedFile.boxes[1].type).toEqual('mdat');
    });

    it('should limit the number of samples without per-sample fields to the size of the buffer', function() {
      // 16 bytes for the trun box and 8 bytes for the header of the mdat box
      expect(ISOBoxer.parseBuffer(segment(1024, 1000)).boxes[0].samples.length).toEqual(1024);
      expect(function() { ISOBoxer.parseBuffer(segment(1025, 1000)); }).toThrow();
    });

    it('should parse trun boxes that rely on the tfhd defaults, as for E-AC-3', function() {
      // Constant frame size audio: 1536 samples per frame at 48 kHz, so ~31 frames per second. A 10 second
      // fragment declares 313 samples in a 20 byte trun box, while the mdat box holds them at e.g. 384 bytes each
      var trun = new Uint8Array(fullBox('trun', 0x000001, uint32(313).concat(uint32(0))));
      var mdat = new Uint8Array(8 + 313 * 384);
      mdat.set(uint32(mdat.length).concat([0x6d, 0x64, 0x61, 0x74]));
      var bytes = new Uint8Array(trun.length + mdat.length);
      bytes.set(trun);
      bytes.set(mdat, trun.length);

      var parsedFile = ISOBoxer.parseBuffer(bytes.buffer);
      expect(parsedFile.boxes[0].samples.length).toEqual(313);
      expect(parsedFile.boxes[1].type).toEqual('mdat');
    });

    it('should share the limit for samples without per-sample fields between all boxes', function() {
      // Each trun box declares as many samples as the buffer has bytes, which only one of them may do
      var boxes = 64;
      var bytes = new Uint8Array(boxes * 16);
      for (var i = 0; i < boxes; i++) {
        bytes.set(new Uint8Array(fullBox('trun', 0, uint32(bytes.length))), i * 16);
      }
      expect(function() { ISOBoxer.parseBuffer(bytes.buffer); }).toThrow();

      // Two boxes that stay within the limit together
      var half = new Uint8Array(fullBox('trun', 0, uint32(16)));
      var two = new Uint8Array(32);
      two.set(half);
      two.set(half, 16);
      var parsedFile = ISOBoxer.parseBuffer(two.buffer);
      expect(parsedFile.boxes[0].samples.length + parsedFile.boxes[1].samples.length).toEqual(32);

      // The limit is reset when the same file is parsed again
      expect(new parsedFile.constructor(two.buffer).parse().parse().boxes.length).toEqual(2);
    });

    it('should use the maxEmptyEntryCount option instead of the size of the buffer', function() {
      // Lower than the size of the buffer
      var options = { maxEmptyEntryCount: 500 };
      expect(ISOBoxer.parseBuffer(segment(500, 1000), options).boxes[0].samples.length).toEqual(500);
      expect(function() { ISOBoxer.parseBuffer(segment(501, 1000), options); }).toThrow();

      // Higher than the size of the buffer, which only contains the trun box and not the sample data
      var trun = fullBox('trun', 0, uint32(2000));
      expect(function() { ISOBoxer.parseBuffer(trun); }).toThrow();
      expect(ISOBoxer.parseBuffer(trun, { maxEmptyEntryCount: 2000 }).boxes[0].samples.length).toEqual(2000);
      expect(function() { ISOBoxer.parseBuffer(trun, { maxEmptyEntryCount: 1999 }); }).toThrow();
    });

    it('should fall back to the size of the buffer if the maxEmptyEntryCount option is not a valid number', function() {
      var trun = fullBox('trun', 0, uint32(2000));
      [NaN, -1, '2000', null].forEach(function(value) {
        expect(function() { ISOBoxer.parseBuffer(trun, { maxEmptyEntryCount: value }); }).toThrow();
        expect(ISOBoxer.parseBuffer(segment(1000, 1000), { maxEmptyEntryCount: value }).boxes[0].samples.length).toEqual(1000);
      });
    });

    it('should not limit the number of samples with the skipEmptyEntryCountCheck option', function() {
      var trun = fullBox('trun', 0, uint32(2000));
      expect(function() { ISOBoxer.parseBuffer(trun); }).toThrow();
      expect(ISOBoxer.parseBuffer(trun, { skipEmptyEntryCountCheck: true }).boxes[0].samples.length).toEqual(2000);

      // Takes precedence over maxEmptyEntryCount
      var options = { skipEmptyEntryCountCheck: true, maxEmptyEntryCount: 10 };
      expect(ISOBoxer.parseBuffer(trun, options).boxes[0].samples.length).toEqual(2000);
    });

    it('should not apply the maxEmptyEntryCount option to entries that occupy bytes', function() {
      // sample-size-present, 4 bytes per sample
      var payload = uint32(3).concat(uint32(10), uint32(20), uint32(30));
      var box = ISOBoxer.parseBuffer(fullBox('trun', 0x000200, payload), { maxEmptyEntryCount: 1 }).boxes[0];
      expect(box.samples.length).toEqual(3);
      expect(box.samples[2].sample_size).toEqual(30);
    });

    it('should reject a trun box with per-sample fields and a huge sample_count', function() {
      // sample-size-present, but no sample data
      var trun = fullBox('trun', 0x000200, uint32(0xffffffff));
      expect(function() { ISOBoxer.parseBuffer(trun); }).toThrow();
    });

    it('should bound a trun with per-sample fields by remaining bytes / entry size', function() {
      // duration + size + flags present => 12 bytes per sample. Two full samples (24 bytes) in the payload.
      var twoSamples = uint32(10).concat(uint32(20), uint32(30)).concat(uint32(11), uint32(21), uint32(31));
      // Exactly two samples parses.
      var ok = ISOBoxer.parseBuffer(fullBox('trun', 0x000700, uint32(2).concat(twoSamples))).boxes[0];
      expect(ok.samples.length).toEqual(2);
      expect(ok.samples[1].sample_flags).toEqual(31);
      // A count of 5 fits in the 24 remaining bytes as a raw number, but not at 12 bytes each: rejected up front.
      expect(function() { ISOBoxer.parseBuffer(fullBox('trun', 0x000700, uint32(5).concat(twoSamples))); }).toThrow();
      // The maxEmptyEntryCount option does not loosen this: it only applies to entries without per-sample fields.
      expect(function() {
        ISOBoxer.parseBuffer(fullBox('trun', 0x000700, uint32(5).concat(twoSamples)), { maxEmptyEntryCount: 1000000 });
      }).toThrow();
    });

    it('should reject stsd and dref boxes with a huge entry_count', function() {
      ['stsd', 'dref'].forEach(function(type) {
        var box = fullBox(type, 0, uint32(0xffffffff));
        expect(function() { ISOBoxer.parseBuffer(box); }).toThrow();
      });
    });

    it('should reject an stsd box that declares more entries than it contains', function() {
      // One (empty) 'mp4a' child box, but an entry_count of 3
      var stsd = fullBox('stsd', 0, uint32(3).concat(uint32(8), [0x6d, 0x70, 0x34, 0x61]));
      expect(function() { ISOBoxer.parseBuffer(stsd); }).toThrow();
    });
  });

  describe('when parsing garbage buffer', function() {
    it('should exit the parser if garbage is zero', function() {
      var zero = new Uint8Array(1500);
      var parsedFile = ISOBoxer.parseBuffer(zero.buffer);
      expect(parsedFile.boxes.length).toEqual(1);
      expect(parsedFile.boxes[0].size).toEqual(0);
    })
  });
});
