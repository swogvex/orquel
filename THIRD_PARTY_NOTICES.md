# Third-party notices

Orquel includes work by other people. The installed app carries this file completed with every package
it contains and the text of each licence (`THIRD_PARTY_NOTICES.md` in the app's folder), and so does each
release. That list is made from the build itself, so it names what is really inside.

Two parts have their own files next to it: Electron (`LICENSE.electron.txt`, MIT) and Chromium with
everything it includes (`LICENSES.chromium.html`).

Approved licences: MIT, BSD-2/3-Clause, Apache-2.0, ISC, 0BSD, OFL-1.1 (fonts). Packaging fails on any other,
except for the few packages approved by name in `scripts/notices.mjs`.

## Not packages

| component | licence |
|---|---|
| Tracker domain list (`trackers.txt`), derived from EasyPrivacy by The EasyList authors, https://easylist.to/. Only whole-domain rules are kept; the list stays under the same licence | [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/) |
| SQLite, inside the database module, https://sqlite.org/ | public domain |
| SQLite3 Multiple Ciphers, inside the database module: © 2006-2026 Ulrich Telle | MIT, below |
| Parts of it: libaegis © 2023-2024 Frank Denis · AES code © 2015 Thomas Pornin · miniz © 2013-2014 RAD Game Tools and Valve Software, © 2010-2014 Rich Geldreich and Tenacious Software LLC, © 2016 Martin Raiber | MIT, below |
| Part of it: SHA-2 © 2005, 2007 Olivier Gay | BSD-3-Clause, below |

### MIT licence

```text
Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
associated documentation files (the "Software"), to deal in the Software without restriction, including
without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the
following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial
portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT
LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO
EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER
IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR
THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

### BSD-3-Clause licence (SHA-2, Olivier Gay)

```text
Copyright (C) 2005, 2007 Olivier Gay <olivier.gay@a3.epfl.ch>
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions
are met:
1. Redistributions of source code must retain the above copyright
   notice, this list of conditions and the following disclaimer.
2. Redistributions in binary form must reproduce the above copyright
   notice, this list of conditions and the following disclaimer in the
   documentation and/or other materials provided with the distribution.
3. Neither the name of the project nor the names of its contributors
   may be used to endorse or promote products derived from this software
   without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE PROJECT AND CONTRIBUTORS ``AS IS'' AND
ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE
ARE DISCLAIMED.  IN NO EVENT SHALL THE PROJECT OR CONTRIBUTORS BE LIABLE
FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS
OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION)
HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT
LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY
OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF
SUCH DAMAGE.
```
