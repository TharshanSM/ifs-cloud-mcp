-----------------------------------------------------------------------------
--  Logical unit: WidgetOrder (customer layer)
-----------------------------------------------------------------------------

@Override
PROCEDURE Check_Insert___ (
   newrec_ IN OUT widget_order_tab%ROWTYPE,
   indrec_ IN OUT Indicator_Rec,
   attr_   IN OUT VARCHAR2 )
IS
BEGIN
   super(newrec_, indrec_, attr_);
   Widget_Order_API.Set_Released(newrec_.order_no);
END Check_Insert___;
