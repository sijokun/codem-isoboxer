// ISO/IEC 14496-12:2012 - 8.8.8 Track Run Box
// Note: the 'trun' box has a direct relation to the 'tfhd' box for defaults.
// These defaults are not set explicitly here, but are left to resolve for the user.
ISOBox.prototype._boxProcessors['trun'] = function() {
  this._procFullBox();
  this._procField('sample_count', 'uint', 32);
  if (this.flags & 0x1) this._procField('data_offset', 'int', 32);
  if (this.flags & 0x4) this._procField('first_sample_flags', 'uint', 32);
  // Bytes per sample in this box: the sum of the present per-sample fields, or 0 when none are set and the sizes come
  // from the tfhd/trex defaults. Used to bound sample_count against the box; see _checkEntryCount.
  var bytesPerSample =
    ((this.flags & 0x100) ? 4 : 0) +
    ((this.flags & 0x200) ? 4 : 0) +
    ((this.flags & 0x400) ? 4 : 0) +
    ((this.flags & 0x800) ? 4 : 0);
  this._procEntries('samples', this.sample_count, function(sample) {
    if (this.flags & 0x100) this._procEntryField(sample, 'sample_duration', 'uint', 32);
    if (this.flags & 0x200) this._procEntryField(sample, 'sample_size', 'uint', 32);
    if (this.flags & 0x400) this._procEntryField(sample, 'sample_flags', 'uint', 32);
    if (this.flags & 0x800) this._procEntryField(sample, 'sample_composition_time_offset', (this.version === 1) ? 'int' : 'uint',  32);
  }, bytesPerSample);
};
