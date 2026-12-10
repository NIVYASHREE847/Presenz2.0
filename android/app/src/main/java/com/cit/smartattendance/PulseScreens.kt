package com.cit.smartattendance

import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import android.os.Bundle
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.TextPaint
import android.text.style.ClickableSpan
import android.text.style.ForegroundColorSpan
import android.text.style.MetricAffectingSpan
import android.text.style.RelativeSizeSpan
import android.text.method.LinkMovementMethod
import android.util.AttributeSet
import android.view.LayoutInflater
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.animation.DecelerateInterpolator
import android.view.animation.OvershootInterpolator
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.content.ContextCompat
import androidx.core.content.res.ResourcesCompat
import androidx.core.view.WindowCompat
import androidx.lifecycle.lifecycleScope
import androidx.recyclerview.widget.RecyclerView
import androidx.viewpager2.widget.ViewPager2
import com.google.android.material.textfield.TextInputEditText
import kotlinx.coroutines.launch
import org.json.JSONObject
import kotlin.math.abs

// ---------- small helpers shared by the Pulse screens ----------

private fun Context.dp(v: Float) = v * resources.displayMetrics.density
private fun View.dp(v: Float) = context.dp(v)

/** "Plain text " + violet serif italic [fancy], like the web's h1 <em>. */
fun pulseTitle(context: Context, plain: String, fancy: String): CharSequence {
    val serif = ResourcesCompat.getFont(context, R.font.instrument_serif_italic)!!
    return SpannableStringBuilder(plain).apply {
        val start = length
        append(fancy)
        setSpan(GradientSerifSpan(serif, 1.14f), start, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    }
}

/** The serif word of a title: bigger, italic, and painted sky-blue through violet. Drawn whole, so it never splits across lines. */
class GradientSerifSpan(private val face: android.graphics.Typeface, private val scale: Float) : android.text.style.ReplacementSpan() {
    private val colors = intArrayOf(0xFF2F8FCB.toInt(), 0xFF6D4BD1.toInt(), 0xFFA57BF0.toInt())
    private fun styled(p: Paint) = TextPaint(p).apply { typeface = face; textSize = p.textSize * scale; letterSpacing = -0.01f }
    override fun getSize(p: Paint, text: CharSequence, start: Int, end: Int, fm: Paint.FontMetricsInt?): Int {
        val sp = styled(p)
        if (fm != null) sp.getFontMetricsInt(fm)
        return sp.measureText(text, start, end).toInt() + (sp.textSize * 0.08f).toInt() // a little room for the italic overhang
    }
    override fun draw(c: Canvas, text: CharSequence, start: Int, end: Int, x: Float, top: Int, y: Int, bottom: Int, p: Paint) {
        val sp = styled(p)
        val w = sp.measureText(text, start, end)
        sp.shader = android.graphics.LinearGradient(x, 0f, x + w, 0f, colors, floatArrayOf(0f, 0.55f, 1f), android.graphics.Shader.TileMode.CLAMP)
        c.drawText(text, start, end, x, y.toFloat(), sp)
    }
}

/** Glass buttons: a pill-shaped shadow, and they sink a little under the finger and spring back. */
@SuppressLint("ClickableViewAccessibility")
fun View.pressScale() {
    outlineProvider = object : android.view.ViewOutlineProvider() {
        override fun getOutline(v: View, o: android.graphics.Outline) = o.setRoundRect(0, 0, v.width, v.height, v.height / 2f)
    }
    if (android.os.Build.VERSION.SDK_INT >= 28) outlineSpotShadowColor = 0xFF0E1B2B.toInt()
    setOnTouchListener { v, e ->
    when (e.actionMasked) {
        MotionEvent.ACTION_DOWN -> v.animate().scaleX(0.96f).scaleY(0.96f).setDuration(110).start()
        MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL ->
            v.animate().scaleX(1f).scaleY(1f).setDuration(320).setInterpolator(OvershootInterpolator(3f)).start()
    }
    false
    }
}

/** Light status-bar icons on the light Pulse background. */
fun BaseActivity.lightBars() {
    WindowCompat.getInsetsController(window, window.decorView).apply {
        isAppearanceLightStatusBars = true
        isAppearanceLightNavigationBars = true
    }
}

/** The morning-window ring: lilac track with a sky arc that sweeps in. */
class ClockRingView(context: Context, attrs: AttributeSet? = null) : View(context, attrs) {
    private val stroke = dp(24f)
    private val track = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE; strokeWidth = stroke; color = ContextCompat.getColor(context, R.color.lilac_l)
    }
    private val arc = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE; strokeWidth = stroke; strokeCap = Paint.Cap.ROUND
        color = ContextCompat.getColor(context, R.color.sky)
    }
    private val box = RectF()
    var sweep = 40f
        set(v) { field = v; invalidate() }

    override fun onDraw(canvas: Canvas) {
        val r = minOf(width, height) / 2f - stroke / 2f
        box.set(width / 2f - r, height / 2f - r, width / 2f + r, height / 2f + r)
        canvas.drawOval(box, track)
        if (sweep > 0.5f) canvas.drawArc(box, -90f, sweep, false, arc)
    }

    fun play() {
        ValueAnimator.ofFloat(0f, 40f).apply {
            duration = 900; startDelay = 150; interpolator = DecelerateInterpolator(2f)
            addUpdateListener { sweep = it.animatedValue as Float }
        }.start()
    }
}

// ---------- onboarding ----------

/** First run: three swipeable slides (parallax swipe), then the login screen. */
class WelcomeActivity : BaseActivity() {
    private val slides = intArrayOf(R.layout.item_onb_1, R.layout.item_onb_2, R.layout.item_onb_3)
    private val pages = arrayOfNulls<View>(3)
    private val played = BooleanArray(3)
    private var windowFrom = "7:50"
    private var windowTo: String? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_welcome)
        lightBars()
        val pager = findViewById<ViewPager2>(R.id.pager)
        val dots = findViewById<LinearLayout>(R.id.dots)
        val back = findViewById<View>(R.id.btnBack)
        val next = findViewById<View>(R.id.btnNext)
        val nextLabel = findViewById<TextView>(R.id.nextLabel)

        pager.adapter = object : RecyclerView.Adapter<RecyclerView.ViewHolder>() {
            override fun getItemCount() = slides.size
            override fun getItemViewType(position: Int) = position
            override fun onCreateViewHolder(parent: ViewGroup, type: Int) =
                object : RecyclerView.ViewHolder(LayoutInflater.from(parent.context).inflate(slides[type], parent, false)) {}
            override fun onBindViewHolder(holder: RecyclerView.ViewHolder, position: Int) {
                pages[position] = holder.itemView
                fillSlide(holder.itemView, position)
                if (position == pager.currentItem) playSlide(position)
            }
        }
        pager.offscreenPageLimit = 2
        // Parallax: the picture lags behind the swipe and shrinks a little, the text fades.
        pager.setPageTransformer { page, pos ->
            val w = page.width.toFloat()
            page.findViewById<View>(R.id.art)?.apply {
                translationX = pos * w * 0.5f
                val s = 1f - 0.15f * abs(pos).coerceAtMost(1f)
                scaleX = s; scaleY = s
                alpha = 1f - 0.6f * abs(pos).coerceAtMost(1f)
            }
            page.findViewById<View>(R.id.title)?.apply { translationX = pos * w * 0.18f; alpha = 1f - abs(pos) * 1.3f }
            page.findViewById<View>(R.id.body)?.apply { translationX = pos * w * 0.3f; alpha = 1f - abs(pos) * 1.6f }
        }

        repeat(slides.size) {
            dots.addView(View(this).apply {
                setBackgroundResource(R.drawable.bg_dot)
                layoutParams = LinearLayout.LayoutParams(dp(6f).toInt(), dp(6f).toInt()).apply { marginEnd = dp(6f).toInt() }
            })
        }

        pager.registerOnPageChangeCallback(object : ViewPager2.OnPageChangeCallback() {
            override fun onPageSelected(i: Int) {
                for (k in 0 until dots.childCount) animateDot(dots.getChildAt(k), k == i)
                val showBack = i > 0
                if (showBack != (back.alpha > 0.5f)) {
                    back.isClickable = showBack
                    back.animate().alpha(if (showBack) 1f else 0f).scaleX(if (showBack) 1f else 0.6f)
                        .scaleY(if (showBack) 1f else 0.6f).setDuration(220).start()
                }
                val label = if (i == slides.lastIndex) "Let’s start" else "Next"
                if (nextLabel.text != label) nextLabel.animate().alpha(0f).translationY(dp(8f)).setDuration(120).withEndAction {
                    nextLabel.text = label
                    nextLabel.translationY = -dp(8f)
                    nextLabel.animate().alpha(1f).translationY(0f).setDuration(180).start()
                }.start()
                playSlide(i)
                pager.performHapticFeedback(android.view.HapticFeedbackConstants.CLOCK_TICK)
            }
        })
        back.alpha = 0f; back.scaleX = 0.6f; back.scaleY = 0.6f; back.isClickable = false

        next.pressScale()
        next.setOnClickListener { if (pager.currentItem == slides.lastIndex) finishOnboarding() else pager.currentItem += 1 }
        back.setOnClickListener { pager.currentItem -= 1 }
        findViewById<View>(R.id.btnSkip).setOnClickListener { finishOnboarding() }

        // The real morning window from the server (the college can change it); keeps the 7:50 default if offline.
        lifecycleScope.launch {
            try {
                val w = Api.health(Prefs.serverUrl).getJSONObject("window")
                windowFrom = w.str("start").removePrefix("0")
                windowTo = w.str("end").removePrefix("0")
                pages[2]?.let { fillSlide(it, 2) }
            } catch (_: Exception) { }
        }
    }

    private fun animateDot(dot: View, on: Boolean) {
        dot.setBackgroundResource(if (on) R.drawable.bg_dot_on else R.drawable.bg_dot)
        val from = dot.layoutParams.width
        val to = dp(if (on) 26f else 6f).toInt()
        ValueAnimator.ofInt(from, to).apply {
            duration = 280; interpolator = DecelerateInterpolator()
            addUpdateListener { dot.layoutParams = dot.layoutParams.apply { width = it.animatedValue as Int } }
        }.start()
    }

    private fun fillSlide(v: View, i: Int) {
        val title = v.findViewById<TextView>(R.id.title)
        val body = v.findViewById<TextView>(R.id.body)
        when (i) {
            0 -> {
                title.text = pulseTitle(this, "Show up. We handle the ", "register.")
                body.text = "Scan the class QR and take a quick face check. Your attendance is in, in under 10 seconds."
            }
            1 -> {
                title.text = pulseTitle(this, "Scan. Smile. ", "Done.")
                body.text = "Three quiet checks: the class QR, your place in the room and your face. Nobody can mark for a friend."
            }
            2 -> {
                title.text = pulseTitle(this, "One check-in, ", "every morning.")
                v.findViewById<TextView>(R.id.clockFrom).text = windowFrom
                val to = windowTo
                v.findViewById<TextView>(R.id.clockTo).text = if (to != null) "UNTIL $to" else "MORNING WINDOW"
                body.text = "Mark your attendance " + (if (to != null) "between $windowFrom and $to" else "in the morning window") +
                    ". The server’s clock decides, so changing your phone’s time will not help."
            }
        }
    }

    /** A small entrance for each slide's picture, once. */
    private fun playSlide(i: Int) {
        val v = pages[i] ?: return
        if (played[i]) return
        played[i] = true
        when (i) {
            0 -> {
                listOf(R.id.passBack to -26f, R.id.passMid to 22f).forEach { (id, r) ->
                    v.findViewById<View>(id).apply {
                        val end = rotation
                        rotation = end + r * 0.6f; alpha = 0f
                        animate().rotation(end).alpha(1f).setDuration(700).setInterpolator(DecelerateInterpolator(2f)).start()
                    }
                }
                v.findViewById<View>(R.id.passFront).apply {
                    translationY = dp(40f); alpha = 0f
                    animate().translationY(0f).alpha(1f).setDuration(600).setInterpolator(DecelerateInterpolator(2f)).start()
                }
                v.findViewById<View>(R.id.stamp).apply {
                    scaleX = 2.2f; scaleY = 2.2f; alpha = 0f
                    animate().scaleX(1f).scaleY(1f).alpha(1f).setStartDelay(650).setDuration(380)
                        .setInterpolator(OvershootInterpolator(2.5f)).start()
                }
            }
            1 -> {
                v.findViewById<View>(R.id.phone).apply {
                    scaleX = 0.8f; scaleY = 0.8f; alpha = 0f
                    animate().scaleX(1f).scaleY(1f).alpha(1f).setDuration(500).setInterpolator(OvershootInterpolator(1.4f)).start()
                }
                v.findViewById<View>(R.id.ring).animate().rotationBy(360f).setDuration(40_000).setInterpolator(null).start()
                listOf(R.id.chipQr, R.id.chipRoom, R.id.chipFace).forEachIndexed { k, id ->
                    v.findViewById<View>(id).apply {
                        scaleX = 0.4f; scaleY = 0.4f; alpha = 0f
                        animate().scaleX(1f).scaleY(1f).alpha(1f).setStartDelay(300L + k * 180).setDuration(420)
                            .setInterpolator(OvershootInterpolator(2f)).withEndAction { float(this, k) }.start()
                    }
                }
            }
            2 -> {
                v.findViewById<ClockRingView>(R.id.clock).play()
                v.findViewById<View>(R.id.clockFrom).apply {
                    alpha = 0f; translationY = dp(12f)
                    animate().alpha(1f).translationY(0f).setStartDelay(200).setDuration(500).start()
                }
            }
        }
    }

    /** Chips bob gently up and down, each a little out of step. */
    private fun float(chip: View, k: Int) {
        ValueAnimator.ofFloat(0f, -dp(6f)).apply {
            duration = 1800L + k * 300; repeatMode = ValueAnimator.REVERSE; repeatCount = ValueAnimator.INFINITE
            interpolator = android.view.animation.AccelerateDecelerateInterpolator()
            addUpdateListener { chip.translationY = it.animatedValue as Float }
        }.start()
    }

    private fun finishOnboarding() {
        Prefs.onboarded = true
        startActivity(android.content.Intent(this, LoginActivity::class.java))
        @Suppress("DEPRECATION") overridePendingTransition(android.R.anim.fade_in, android.R.anim.fade_out)
        finish()
    }
}

// ---------- login ----------

/** Login for both roles on one screen, with a Student / Faculty switch (like the web app). */
class LoginActivity : BaseActivity() {
    private var role = "student"

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_login)
        lightBars()
        role = intent.getStringExtra("role") ?: "student"
        findViewById<TextView>(R.id.loginTitle).text = pulseTitle(this, "Welcome\n", "back")

        val thumb = findViewById<View>(R.id.roleThumb)
        val track = findViewById<View>(R.id.roleSwitch)
        track.post {
            thumb.layoutParams = thumb.layoutParams.apply { width = (track.width - track.paddingLeft - track.paddingRight) / 2 }
            setRole(role, animate = false)
        }
        findViewById<View>(R.id.roleStudentTap).setOnClickListener { setRole("student", animate = true) }
        findViewById<View>(R.id.roleFacultyTap).setOnClickListener { setRole("faculty", animate = true) }
        // ponytail: Google sign-in needs google-services.json (Android app + SHA-1 in Firebase); btnGoogle and orText stay hidden until then.

        val idInput = findViewById<TextInputEditText>(R.id.loginIdInput)
        val passwordInput = findViewById<TextInputEditText>(R.id.passwordInput)
        val btnLogin = findViewById<View>(R.id.btnLogin)
        btnLogin.pressScale()
        btnLogin.setOnClickListener {
            val loginId = idInput.text?.toString()?.trim().orEmpty()
            val password = passwordInput.text?.toString().orEmpty()
            if (loginId.isEmpty() || password.isEmpty()) {
                toast(if (role == "faculty") "Enter your college email and password" else "Enter your register number and password")
                return@setOnClickListener
            }
            btnLogin.isEnabled = false
            val arrow = findViewById<View>(R.id.loginArrow)
            arrow.animate().translationX(dp(6f)).setDuration(200).start()
            launchApi(findViewById(R.id.progress)) {
                try {
                    val res = Api.post("/api/auth/login", JSONObject()
                        .put("role", role).put("loginId", loginId).put("password", password)
                        .put("deviceHash", DeviceId.get(this)))
                    Prefs.saveLogin(res)
                    goTo(if (Prefs.role == "faculty") FacultyHomeActivity::class.java else StudentHomeActivity::class.java, clearTask = true)
                } finally {
                    btnLogin.isEnabled = true
                    arrow.animate().translationX(0f).setDuration(200).start()
                }
            }
        }
        findViewById<View>(R.id.btnServer).setOnClickListener { editServerAddress() }

        // Entrance: title rises, the sheet slides up from the bottom.
        val hero = findViewById<View>(R.id.hero)
        val sheet = findViewById<View>(R.id.sheet)
        hero.alpha = 0f; hero.translationY = dp(24f)
        hero.animate().alpha(1f).translationY(0f).setDuration(600).setInterpolator(DecelerateInterpolator(2f)).start()
        sheet.translationY = resources.displayMetrics.heightPixels * 0.6f
        sheet.animate().translationY(0f).setStartDelay(120).setDuration(650).setInterpolator(DecelerateInterpolator(2.5f)).start()
    }

    private fun setRole(newRole: String, animate: Boolean) {
        role = newRole
        val faculty = role == "faculty"
        val track = findViewById<View>(R.id.roleSwitch)
        val thumb = findViewById<View>(R.id.roleThumb)
        val x = if (faculty) (track.width - track.paddingLeft - track.paddingRight) / 2f else 0f
        if (animate) thumb.animate().translationX(x).setDuration(320).setInterpolator(OvershootInterpolator(1.1f)).start()
        else thumb.translationX = x

        val white = ContextCompat.getColor(this, R.color.white)
        val soft = ContextCompat.getColor(this, R.color.pulse_soft)
        listOf(R.id.roleStudent to !faculty, R.id.roleFaculty to faculty).forEach { (id, on) ->
            findViewById<TextView>(id).apply {
                setTextColor(if (on) white else soft)
                compoundDrawablesRelative[0]?.let { d ->
                    val s = dp(20f).toInt(); d.setBounds(0, 0, s, s)
                    setCompoundDrawablesRelative(d, null, null, null)
                }
                compoundDrawableTintList = ColorStateList.valueOf(if (on) white else soft)
            }
        }

        val sub = findViewById<TextView>(R.id.loginSub)
        val label = findViewById<TextView>(R.id.idLabel)
        val layout = findViewById<com.google.android.material.textfield.TextInputLayout>(R.id.loginIdLayout)
        val input = findViewById<TextInputEditText>(R.id.loginIdInput)
        val swap = {
            sub.text = if (faculty) "Run the morning attendance from any phone or computer." else "Sign in to mark your morning attendance."
            label.text = if (faculty) "College email" else "Register number"
            findViewById<TextView>(R.id.orText).text = if (faculty) "or with college email" else "or with register number"
            layout.setStartIconDrawable(if (faculty) R.drawable.ic_mail else R.drawable.ic_idcard)
            input.hint = if (faculty) "name@citchennai.net" else "24CS0616"
            input.inputType = if (faculty) android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS
            else android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS
            input.setText("")
            signupLink(faculty)
        }
        if (!animate) return swap()
        listOf(sub, label, layout).forEach { v ->
            v.animate().alpha(0f).setDuration(110).withEndAction { swap(); v.animate().alpha(1f).setDuration(200).start() }.start()
        }
    }

    private fun signupLink(faculty: Boolean) {
        val tv = findViewById<TextView>(R.id.btnSignup)
        val lead = if (faculty) "New faculty?  " else "New here?  "
        val violet = ContextCompat.getColor(this, R.color.lilac_d)
        tv.text = SpannableStringBuilder(lead).apply {
            val start = length
            append("Create account")
            setSpan(object : ClickableSpan() {
                override fun onClick(widget: View) {
                    goTo(if (role == "faculty") FacultySignupActivity::class.java else StudentSignupActivity::class.java)
                }
                override fun updateDrawState(ds: TextPaint) {
                    ds.color = violet; ds.isUnderlineText = false
                    ds.typeface = ResourcesCompat.getFont(this@LoginActivity, R.font.dm_sans_medium)
                }
            }, start, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
        tv.movementMethod = LinkMovementMethod.getInstance()
        tv.highlightColor = 0
    }
}

/** Signup screens: white round back button, small centred bar title, big two-tone title. */
fun BaseActivity.signupHeader(bar: String, plain: String, fancy: String) {
    lightBars()
    findViewById<View>(R.id.btnBack).apply { pressScale(); setOnClickListener { finish() } }
    findViewById<TextView>(R.id.signupBarTitle).text = bar
    findViewById<TextView>(R.id.signupTitle).text = pulseTitle(this, plain, fancy)
}
