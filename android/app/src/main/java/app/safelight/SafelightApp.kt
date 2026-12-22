package app.safelight

import android.app.Application

/** Holds what must outlive a window: the prints and the job runner. */
class SafelightApp : Application() {
    val prints by lazy { Prints(this) }
    val developer by lazy { Developer(this, prints) }
}
