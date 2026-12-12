package com.reductivist.switchback.recorder

import androidx.core.content.FileProvider

/**
 * Hands exported files (cache/exports only) to the share sheet. Its own class, so the manifest
 * merger never mixes it up with the app's own FileProvider.
 */
class SwitchbackShareProvider : FileProvider()
