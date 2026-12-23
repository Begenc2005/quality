#pragma once
#include "util.h"

/// The engine stops when the folder it works in has letters that the code page of this Windows does
/// not know, for example a user called "Şükrü" on an English Windows. For such a PC this gives the
/// same folder under a plain name, through a directory link that is removed when the app closes.
/// `folder` must be inside dataFolder(). Other paths come back unchanged.
fs::path plainPath(const fs::path& folder);
